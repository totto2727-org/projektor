"""Independent JSON Lines implementation of three release-library functions after routing.

Input: {port: core|rest|mcp, operation: index|book|workflow, input?: JSON,
        principal?: reader|unknownToken|noRead}. See README for distinct input projections.
Output: {status,body}. For MCP body is the text-decoded result plus error flag, not an HTTP error.
"""
import hashlib
import json
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parent
BOOKS = json.loads((ROOT / 'playbooks.json').read_text())
DOC = json.loads((ROOT.parent / 'identity' / 'workflow.json').read_text())
VERSION = hashlib.sha256(json.dumps({k: DOC[k] for k in ('title', 'description', 'content')},
                                    ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()[:12]
MISSING = object()


def kind(value):
    return {type(None): 'null', list: 'array', str: 'string', dict: 'object', bool: 'boolean',
            int: 'number', float: 'number'}[type(value)]


def units(string):
    return len(string.encode('utf-16-le', errors='surrogatepass')) // 2


def reply(port, status, value):
    if port == 'mcp':
        return {'status': 200, 'body': {'text': value, 'isError': status != 200}}
    return {'status': status, 'body': value}


def invalid(port, field, issue, form=None):
    fields = {field: [issue]} if field else {}
    details = {'formErrors': [form] if form else []}
    if fields:
        details['fieldErrors'] = fields
    if port == 'mcp':
        error = {'code': 'validation', 'message': form or 'Invalid arguments'}
        if fields:
            error.update(fields=fields, hint=f'Fix {field} and retry.')
        return reply(port, 400, {'error': error})
    if port == 'rest':
        return reply(port, 400, {'error': details})
    return reply(port, 400, {'kind': 'validation', 'message': 'Validation failed', 'details': details})


def book(port, name):
    if port == 'mcp':
        if not isinstance(name, dict):
            raise ValueError('RPC framing, including non-object arguments, is outside this projection')
        if 'name' not in name:
            return invalid(port, 'name', 'is required', 'Missing required argument(s): name')
        name = name['name']
        if not isinstance(name, str):
            return invalid(port, 'name', f'must be string, got {kind(name)}')
        if not name:
            return invalid(port, None, None, 'name is required')
    if not isinstance(name, str):
        raise ValueError('Private typed slot and matched HTTP path capture both require a string')
    for entry in BOOKS:
        if entry['name'] == name:
            return reply(port, 200, entry)
    details = {'validNames': [entry['name'] for entry in BOOKS]}
    message = f'Unknown playbook "{name}"'
    if port == 'rest':
        return reply(port, 404, {'error': message, **details})
    if port == 'core':
        return reply(port, 404, {'kind': 'not_found', 'message': message, 'details': details})
    hints = [(('wiki', 'page'), 'Wiki pages are addressed by slug. Use search_wiki or wiki_tree to find one.'),
             (('session',), 'Sessions come from register_agent; an ended session no longer exists to call.'),
             (('issue',), 'Refs look like PROJ-42 (project key + number). Use search_issues to find one.'),
             (('project',), 'Projects are addressed by UUID or key (e.g. PROJ). Use list_projects to see them.')]
    hint = next((v for words, v in hints if any(w in message.lower() for w in words)),
                'Check the id or ref. Use the matching search_ or list_ tool to look it up.')
    return reply(port, 404, {'error': {'code': 'not_found', 'message': message, 'details': details, 'hint': hint}})


def workflow(port, raw):
    if port == 'rest':
        values = [v for k, v in raw if k == 'ifVersion'] if raw is not MISSING else []
        raw = {} if not values else {'ifVersion': values[0] if len(values) == 1 else values}
    if raw is MISSING:
        raw = {}
    if not isinstance(raw, dict):
        if port != 'core':
            raise ValueError('Unmatched HTTP requests / non-object tool arguments are not domain input')
        return invalid(port, None, None, f'Invalid input: expected object, received {kind(raw)}')
    value = raw.get('ifVersion', MISSING)
    if value is not MISSING and not isinstance(value, str):
        error = (f'must be string, got {kind(value)}' if port == 'mcp' and value is not None
                 else f'Invalid input: expected string, received {kind(value)}')
        return invalid(port, 'ifVersion', error)
    if isinstance(value, str) and (units(value) if port == 'mcp' else len(value)) > 64:
        return invalid(port, 'ifVersion', 'must be at most 64 characters' if port == 'mcp'
                       else 'Too big: expected string to have <=64 characters')
    return reply(port, 200, {'unchanged': True, 'version': VERSION} if value == VERSION else {**DOC, 'version': VERSION})


def call(row):
    port = row['port']
    if port not in ('core', 'rest', 'mcp'):
        raise ValueError('Unrecognized port')
    principal = row.get('principal', 'reader')
    if principal != 'reader':
        if port != 'core':
            raise ValueError('HTTP/OAuth gateway failures belong to the authentication port')
        status, text = {'noRead': (403, "Token lacks 'read' scope"), 'unknownToken': (401, 'Unauthorized')}[principal]
        return reply(port, status, {'message': text})
    operation = row['operation']
    if operation == 'index':
        return reply(port, 200, [{k: v for k, v in entry.items() if k != 'content'} for entry in BOOKS])
    if operation == 'book':
        return book(port, row.get('input', {} if port == 'mcp' else MISSING))
    if operation == 'workflow':
        return workflow(port, row.get('input', MISSING))
    raise ValueError('Unrecognized operation')


if __name__ == '__main__':
    for line in sys.stdin:
        print(json.dumps(call(json.loads(line))), flush=True)
