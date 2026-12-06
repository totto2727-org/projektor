"""Generate requests from FSL dispositions, or compare observable output from an independent executable."""
import argparse
import json
from pathlib import Path
import sys

from reference import BOOKS, MISSING, VERSION, call


HERE = Path(__file__).resolve().parent


def dumps(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=True, separators=(',', ':'))


def examples(query, port):
    if query == 'Registry':
        return [('index', MISSING), ('index', {'unknown': 'ignored'})] if port == 'mcp' else [('index', MISSING)]
    if query in ('ExactBook', 'MissingBook'):
        names = [b['name'] for b in BOOKS] if query == 'ExactBook' else ['EPIC-GOAL', '  ', 'wiki', 'session', 'issue', 'project', 'quote"slash', '日本語', 'é', 'e\u0301']
        if port == 'core' and query == 'MissingBook':
            names.append('')
        return [('book', {'name': n} if port == 'mcp' else n) for n in names]
    if query == 'InvalidVersion':
        values = ['a'*65, '😀'*65, 'e\u0301'*32+'x']
        if port == 'mcp':
            values += ['😀'*33, '😀'*32+'x', '😀'*64]
        if port != 'rest':
            values += [None, 1, False, [], {}]
        requests = [('workflow', [['ifVersion', v]] if port == 'rest' else {'ifVersion': v}) for v in values]
        if port == 'rest':
            requests.append(('workflow', [['ifVersion', VERSION], ['ifVersion', VERSION]]))
        if port == 'core':
            requests += [('workflow', v) for v in [None, 1, False, [], 'raw']]
        return requests
    values = [VERSION] if query == 'MatchingVersion' else ['', 'a'*64, '😀'*32, VERSION.upper(), ' '+VERSION, 'old']
    if query == 'OtherVersion' and port != 'mcp':
        values += ['😀'*33, '😀'*32+'x', '😀'*64]
    requests = [('workflow', [['ifVersion', v]] if port == 'rest' else {'ifVersion': v}) for v in values]
    if query == 'OtherVersion':
        requests += [('workflow', MISSING), ('workflow', [['extra','ignored']] if port == 'rest' else {'extra':None})]
    return requests


def generate(model):
    if (model['spec'], model['result']) != ('ReleaseLibrary', 'conformance'):
        raise ValueError('Wrong FSL model or command')
    initial, = (s['id'] for s in model['states'] if s['depth'] == 0)
    ids = {dumps(s['state']): s['id'] for s in model['states']}
    transitions = {(v['state'], v['action']['name'], dumps(v['action']['params'])): v['outcome']['state']
                   for v in model['vectors'] if v['outcome']['kind'] == 'ok'}
    for port in ['core','rest','mcp']:
        for principal, subject in [('Reader','reader'),('MissingCapability','noRead'),('InvalidCredential','unknownToken')]:
            if port != 'core' and subject != 'reader':
                continue
            for query in ['Registry','ExactBook','MissingBook','InvalidVersion','MatchingVersion','OtherVersion']:
                if principal == 'Reader' and query in ('MatchingVersion','OtherVersion'):
                    state = transitions[initial,'request',dumps({'second':False,'matching':query == 'MatchingVersion'})]
                    outcome = transitions[ids[dumps(state)],'finish',dumps({'success':True})]['left']
                else:
                    outcome = transitions[initial,'direct',dumps({'principal':principal,'query':query})]['result']
                for operation, args in examples(query, port):
                    request = {'port':port,'principal':subject,'operation':operation}
                    if args is not MISSING:
                        request['input'] = args
                    yield {'request':request, 'outcome':outcome}
        if port == 'mcp':
            # Adapter pre-validation, separate from the typed Core playbook lookup.
            for args in [{}, {'name': ''}, {'name': None}, {'name':1}, {'name':[]}, {'name':{}}, {'name': False}]:
                yield {'request':{'port':port, 'principal':'reader','operation':'book','input':args},'outcome':'Validation'}


def classification(request, result):
    body = result['body']
    if request['port'] == 'mcp':
        if body['isError']:
            return {'not_found':'NotFound','validation':'Validation'}[body['text']['error']['code']]
        body = body['text']
    if result['status'] != 200:
        return {400:'Validation',401:'Unauthorized',403:'Forbidden',404:'NotFound'}[result['status']]
    if request['operation'] == 'workflow':
        return 'Short' if 'unchanged' in body else 'Full'
    return 'Body' if request['operation'] == 'book' else 'Index'


def cases(port):
    vectors = [json.loads(s) for s in (HERE/'cases.ndjson').read_text().splitlines()]
    return [v for v in vectors if port == 'all' or v['request']['port'] == port]


def compare(vectors, observed):
    if set(observed) != set(range(len(vectors))):
        raise ValueError('Missing or extra results')
    for i, row in enumerate(vectors):
        request = row['request']; expected = call(request); actual = observed[i]
        if dumps(actual) != dumps(expected) or classification(request, actual) != row['outcome']:
            raise ValueError(f'Case {i} {request}: expected {row["outcome"]} {str(expected)[:400]}, got {str(actual)[:400]}')


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('command', choices=['generate','requests','compare']); cli.add_argument('--port',default='all',choices=['core','rest','mcp','all'])
    args = cli.parse_args()
    if args.command == 'generate':
        for row in generate(json.load(sys.stdin)):
            print(dumps(row))
    elif args.command == 'requests':
        for row in cases(args.port):
            print(dumps(row['request']))
    else:
        data = list(map(json.loads, sys.stdin)); compare(cases(args.port),dict(enumerate(data)))
        print(f'{len(data)} {args.port} release-library results matched FSL and exact content')
