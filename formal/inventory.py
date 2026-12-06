"""Emit portable interface records from a successful native catalog run and route declarations."""
import json
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
CALL = re.compile(r"(?:HttpRouter\.(?:route|add)|HttpApiEndpoint\.(\w+)|((?:workspace|authenticated|public)Route))\(\s*")
ARG = re.compile(r"('(?:[^']*)'|[A-Za-z][A-Za-z\d_]*|\{[^}]*\})\s*,\s*")
CONSTANT = re.compile(r"\bconst\s+([A-Z_\d]+)\s*=\s*'(/[^']*)'")


def declarations():
    paths = [*ROOT.glob('src/api/routes/*.ts'), ROOT/'src/api/worker.ts', ROOT/'src/web/worker.ts',
             *ROOT.glob('src/web/effect-ui/**/*.ts')]
    sources = {str(p.relative_to(ROOT)): p.read_text() for p in paths
               if not p.name.endswith(('.test.ts', '-fixture.ts', 'test-fixture.ts'))}
    constants = {}
    for p in [*ROOT.glob('src/**/*.ts')]:
        if not p.name.endswith('.test.ts'):
            for name, path in CONSTANT.findall(p.read_text()):
                constants.setdefault(name, set()).add(path)
    for source in sources.values():
        for name, base, suffix in re.findall(r'\bconst (\w+) = `\$\{(\w+)\}(/[^`$]+)`', source):
            if base in constants:
                constants.setdefault(name, set()).update(p + suffix for p in constants[base])
    for name, source in sorted(sources.items()):
        surface = 'web' if name.startswith('src/web/') else 'api'
        for call in CALL.finditer(source):
            first = ARG.match(source, call.end())
            second = ARG.match(source, first.end()) if first else None
            if not second:
                raise ValueError(f'Unsupported route declaration: {name}: {source[call.start():call.end()+100]}')
            a, b = first[1], second[1]
            method = call[1].upper() if call[1] else re.search("'([^']+)'", a)[1]
            if b == 'path' and name == 'src/web/worker.ts':
                asset_paths = re.search(r'const assetPaths = \[([^\]]+)\]', source)[1]
                paths = re.findall(r"'([^']+)'", asset_paths)
            elif b.startswith("'"):
                paths = [b[1:-1]]
            else:
                path, = constants[b]
                paths = [path]
            for path in paths:
                rule = {'declaration': name, 'registration': call[2] or ('HttpApiEndpoint' if call[1] else 'HttpRouter')}
                if 'conditional: true' in a:
                    rule['conditional'] = True
                if 'allowQueryWorkspaceFallback: true' in a:
                    rule['queryWorkspaceFallback'] = True
                yield surface, f'{method} {path}', rule


def catalog(log):
    entries = {}
    runtime = set()
    for line in log:
        head, marker, value = line.partition('PROJEKTOR_INTERFACE ')
        if marker and not re.sub(r'\x1b\[[\d;]*m', '', head).strip():
            r = json.loads(value)
            key = r['family'], r['id']
            if key in entries:
                raise ValueError(f'Duplicate runtime registration: {key}')
            entries[key] = r['value']
            if key[0] == 'api':
                runtime.add(key)
    if not all(any(k[0] == f for k in entries) for f in
               ('api','mcp','core-api','core-web','core-result','domain-input','local-ddl')):
        raise ValueError('Missing native interface family')
    declared = set()
    for surface, route, desc in declarations():
        key = surface, route
        declared.add(key)
        if desc['registration'].endswith('Route') and desc['declaration'] != 'src/api/worker.ts' and key not in runtime:
            raise ValueError(f'Unregistered route: {key}')
        if key in entries and isinstance(entries[key], dict) and entries[key] != desc:
            # GET /help is both a Vite document entry and a native Web route.
            desc = {'registrations': [entries[key],desc]}
        entries[key] = desc
    if runtime - declared:
        raise ValueError(f'Unmapped runtime routes: {runtime-declared}')
    for name in ['TOKEN_ENDPOINT','REGISTRATION_ENDPOINT']:
        text = (ROOT/'src/contracts/oauth-provider.ts').read_text()
        path = dict(CONSTANT.findall(text))[name]
        entries['api',f'POST {path}'] = {'registration':'OAuthProvider', 'declaration':'src/contracts/oauth-provider.ts'}
    for (family, id_), value in sorted(entries.items()):
        yield {'family':family, 'id':id_, 'value':value}


if __name__ == '__main__':
    for record in catalog(sys.stdin):
        print(json.dumps(record, sort_keys=True, separators=(',',':'), ensure_ascii=False))
