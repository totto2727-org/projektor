"""Join typed arguments, selected result codecs, actual registrations, and reviewed common capability policies."""
import argparse
import hashlib
import json
from pathlib import Path
import re


def key(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(',', ':'))


def registration_policies():
    result = {}
    for path in sorted(Path('src/core/api').glob('domain-*.ts')):
        for mode, name, privilege in re.findall(r"\b(effectOperation|operation|personalCredential|globalRead)\(\s*'(api\w+)',\s*(?:'(read|write)',)?", path.read_text()):
            if name in result or (mode != 'globalRead' and not privilege):
                raise ValueError(f'Ambiguous common policy for {name}')
            result[name] = {'capability': privilege or 'read', 'selection': 'global' if mode == 'globalRead' else 'workspace',
                            'interactiveHuman': mode == 'personalCredential'}
    return result


def build(arguments, log):
    declarations = arguments['methods']
    registered = {}
    surface = set()
    common = registration_policies()
    docs = {}
    methods = {}
    for line in Path('formal/interfaces.ndjson').read_text().splitlines():
        row = json.loads(line)
        if row['family'] in ('core-api', 'core-web'):
            surface.add(row['id'])
        if row['family'] == 'core-result':
            registered[row['id']] = row['value']
    for line in log:
        prefix, marker, value = line.partition('PROJEKTOR_REPLY_SCHEMA ')
        if not marker or re.sub(r'\x1b\[[\d;]*m', '', prefix).strip():
            continue
        row = json.loads(value)
        name, schema = row['name'], row['schema']
        if name in methods or name not in declarations:
            raise ValueError(f'Unknown or duplicate actual dispatch: {name}')
        if name in registered:
            if registered[name] != schema:
                raise ValueError(f'Native encoder and catalog success differ: {name}')
            ref = 'core-result:' + name
        else:
            ref = 'document:' + hashlib.sha256(key(schema).encode()).hexdigest()[:20]
            if ref in docs and docs[ref] != schema:
                raise ValueError('Result document hash collision')
            docs[ref] = schema
        record = {'args': declarations[name], 'success': ref,
                  'admission': common.get(name, {'selection':'command-specific; not specified by common binding policy'})}
        methods[name] = record
    if set(methods) != set(declarations) or set(methods) != surface or set(common) - set(methods):
        raise ValueError('Named input, result, and registration inventories differ')
    yield {'family':'protocol','id':'native-named-rpc','value':{'argumentFormat':arguments['format'], 'methodCount':len(methods)}}
    for family, entries in [('method',methods),('argument-shape',arguments['types']),('result-document',docs)]:
        for name, value in sorted(entries.items()):
            yield {'family':family,'id':name,'value':value}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('arguments', type=Path)
    parser.add_argument('result_log', type=Path)
    inputs = parser.parse_args()
    with inputs.result_log.open() as log:
        for result in build(json.loads(inputs.arguments.read_text()), log):
            print(key(result))
