"""Index models and recorded evidence by registered port. Never infer a completed operation."""
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import sys


FAMILIES = {'api', 'web', 'mcp', 'core-api', 'core-web'}
# Some obligations cross all operations and cannot be certified per HTTP route.
SYSTEM = {'identity-and-storage-compatibility', 'native-bindings-and-failure-transports',
          'migrations-and-populated-restart', 'cron-and-recovery', 'external-provider-ports',
          'browser-workflows-and-accessibility', 'binary-streams-and-cancellation', 'conditional-integrations'}
SPEC_AXES = {'wire', 'validation-and-error-order', 'shared-state-and-query', 'authorization-and-isolation',
        'timing-and-interleavings', 'persistence-and-external-failures', 'reference-replay', 'portable-conformance-oracle'}


def catalog():
    return {(r['family'], r['id']) for line in Path('formal/interfaces.ndjson').read_text().splitlines()
            for r in [json.loads(line)] if r['family'] in FAMILIES} | {('system',name) for name in SYSTEM}


def load(keys):
    by_key = defaultdict(list)
    evidence = json.loads(Path('formal/evidence.json').read_text())
    for name, item in evidence.items():
        for field in ('reference','model','oracle'):
            if field != 'oracle' or field in item:
                if not Path(item[field]).is_file():
                    raise ValueError(f'{name}: missing {field} file')
        model = Path(item['model']).read_text()
        for requirement in item['requirements']:
            if f'@requirement("{requirement}"' not in model:
                raise ValueError(f'{name}: missing model requirement {requirement}')
        if item['targetEvidence'] not in ('independent-examples','model-selected-native','model-selected-http','model-selected-codec','model-selected-storage'):
            raise ValueError(f'{name}: unknown evidence kind')
        for family, names in item['interfaces'].items():
            for endpoint in names:
                key = family, endpoint
                if key not in keys or name in by_key[key]:
                    raise ValueError(f'{name}: unknown or duplicate registered surface {key}')
                by_key[key].append(name)
    missing = {str(p) for p in Path('formal').rglob('*.fsl')} - {e['model'] for e in evidence.values()}
    if missing:
        raise ValueError(f'Models without a reviewed boundary: {missing}')
    return by_key


def claims(file, keys, axes):
    reviewed = set()
    for row in json.loads(Path('formal', file).read_text()):
        key = row['family'], row['id']
        if key not in keys or key in reviewed or set(row['axes']) != axes:
            raise ValueError(f'{file}: incomplete, unknown or duplicate compatibility claim: {key}')
        for axis, item in row['axes'].items():
            if not item['reason'].strip() or not Path(item['artifact']).is_file():
                raise ValueError(f'{file} {key}/{axis}: missing artifact or explanation')
        reviewed.add(key)
    return reviewed


def admission_projection(keys):
    # A shared pre-handler contract does not specify any tool's business transition.
    indexed = {}
    spec = json.loads(Path('formal/evidence.json').read_text())['tool-admission']
    for line in Path(spec['predicateManifest']).read_text().splitlines():
        row = json.loads(line)
        key = 'mcp', row['name']
        if key in keys:
            if key in indexed or row['decisions'].get('ToHandler', 0) <= 0 or len(row['sha256']) != 64:
                raise ValueError(f'Invalid predicate evidence for {key}')
            indexed[key] = row
        elif row['name'] not in ('formal_unregistered', 'get_formal_unregistered'):
            raise ValueError(f'Unexpected unregistered tool fixture {key}')
    if set(indexed) != {k for k in keys if k[0]=='mcp'}:
        raise ValueError('One or more registered tools have no argument admission rows')
    return indexed


def form_admission_projection(keys):
    # A shared browser form admission contract does not specify any route's business transition.
    indexed = {}
    spec = json.loads(Path('formal/evidence.json').read_text())['form-admission']
    for line in Path(spec['predicateManifest']).read_text().splitlines():
        row = json.loads(line)
        key = 'web', 'POST ' + row['route']
        if key not in keys or key in indexed or len(row['sha256']) != 64:
            raise ValueError(f'Invalid form admission evidence for {key}')
        indexed[key] = row
    if set(indexed) != {k for k in keys if k[0] == 'web' and k[1].startswith('POST ')}:
        raise ValueError('One or more registered Web POST routes have no form admission rows')
    return indexed


def inventory():
    keys = catalog()
    partial = load(keys)
    admission = admission_projection(keys)
    form_admission = form_admission_projection(keys)
    specified = claims('specification-claims.json', keys, SPEC_AXES)
    replaced = claims('replacement-claims.json', specified, {'independent-port-replay'})
    for family, name in sorted(keys):
        key = family, name
        yield {'family':family, 'id':name, 'evidence':partial[key],
               **({'argument-preflight':admission[key]} if key in admission else {}),
               **({'form-preflight':form_admission[key]} if key in form_admission else {}),
               'status':'reviewed' if key in specified else 'partial' if partial[key] else 'ingress-only' if (key in admission or key in form_admission) else 'unmapped',
               'replacement':'reviewed' if key in replaced else 'unverified'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--list', action='store_true')
    parser.add_argument('--require-spec-complete', action='store_true')
    parser.add_argument('--require-complete', action='store_true')
    args = parser.parse_args()
    rows = list(inventory())
    if args.list:
        for r in rows:
            print(json.dumps(r,sort_keys=True))
    else:
        print(json.dumps({f:dict(Counter(r['status'] for r in rows if r['family']==f)) for f in sorted(FAMILIES|{'system'})},sort_keys=True))
    if (args.require_spec_complete or args.require_complete) and any(r['status'] != 'reviewed' for r in rows):
        sys.exit('Specification gate open: per-surface and whole-system claims are missing. No rewrite-ready conclusion.')
    if args.require_complete and any(r['replacement'] != 'reviewed' for r in rows):
        sys.exit('Replacement gate open: per-surface and whole-system claims are missing. No rewrite-ready conclusion.')


if __name__ == '__main__':
    main()
