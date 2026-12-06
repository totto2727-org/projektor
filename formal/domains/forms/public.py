"""Replay FormAdmission classes and cold SSR form contracts against disposable local Workers."""
import argparse
from http.client import HTTPConnection
import json
from pathlib import Path
import sys
from urllib.parse import urlencode, urljoin, urlsplit
from uuid import uuid4

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / 'relations'))
sys.path.insert(0, str(HERE.parent / 'navigation'))
from document import Document
from driver import Graph

BOUNDARY = '----ProjektorFormalFormBoundary7d9a'
PORTS = {
    row['route']: row
    for row in (json.loads(line) for line in (HERE / 'ports.ndjson').read_text().splitlines())
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def multipart_body(fields, file_field=None):
    chunks = []
    for name, value in fields.items():
        chunks.append(
            f'--{BOUNDARY}\r\n'
            f'Content-Disposition: form-data; name="{name}"\r\n\r\n'
            f'{value}\r\n'
        )
    if file_field is not None:
        name, filename, content = file_field
        chunks.append(
            f'--{BOUNDARY}\r\n'
            f'Content-Disposition: form-data; name="{name}"; filename="{filename}"\r\n'
            f'Content-Type: text/plain\r\n\r\n'
            f'{content}\r\n'
        )
    chunks.append(f'--{BOUNDARY}--\r\n')
    return ''.join(chunks).encode('utf-8')


class WebClient:
    def __init__(self, origin):
        Graph(origin, 'unused').client.close()  # Enforce strict loopback origin grammar.
        self.origin = origin
        self.target = urlsplit(origin)

    def request(self, method, path, body=None, headers=None):
        url = urlsplit(urljoin(self.origin, path))
        require((url.scheme, url.netloc) == (self.target.scheme, self.target.netloc), 'Off-origin address')
        conn = HTTPConnection(url.hostname, url.port, timeout=15)
        try:
            req_path = url.path + ('?' + url.query if url.query else '')
            conn.request(method, req_path, body, headers or {})
            response = conn.getresponse()
            return (
                response.status,
                {k.lower(): v for k, v in response.getheaders()},
                response.read().decode('utf-8', errors='replace'),
            )
        finally:
            conn.close()


def classify(route_kind, status, headers, body):
    if status == 403:
        return 'Origin'
    if status == 415:
        return 'Unsupported'
    if status == 400:
        if 'text/html' in headers.get('content-type', '') and 'id="recovery-title"' in body and 'id="recovery-content"' in body:
            return 'Recovery'
        return 'Invalid'
    if status == 404:
        return 'Domain' if route_kind == 'WikiRaw' else 'NotFound'
    if status == 303 or (status == 201 and route_kind == 'Multi'):
        return 'Domain'
    raise ValueError(f'Unexpected status {status} for {route_kind}: {body[:200]}')


def verify_cold_ssr_forms(web, ws, project_id):
    checks = [
        (f'/?{urlencode({"workspace": ws})}', '/projects/new'),
        (f'/issues?{urlencode({"workspace": ws, "projectId": project_id})}', '/issues/create'),
        (f'/wiki/new?{urlencode({"workspace": ws, "scope": "workspace"})}', '/wiki/new'),
        (f'/settings/groups?{urlencode({"workspace": ws})}', '/settings/groups/create'),
        (f'/settings/tokens?{urlencode({"workspace": ws})}', '/settings/tokens/create'),
        (f'/feedback?{urlencode({"workspace": ws, "projectId": project_id})}', '/feedback/new'),
    ]
    checked = []
    for get_path, route in checks:
        status, headers, html = web.request('GET', get_path)
        require(status == 200 and 'text/html' in headers.get('content-type', ''), f'Cold SSR GET {get_path}: {status}')
        doc = Document(html).root
        forms = [
            f for f in doc.all('form')
            if f.attrs.get('method', '').lower() == 'post'
            and urlsplit(f.attrs.get('action', '')).path == route
        ]
        require(len(forms) >= 1, f'Missing cold SSR POST form for {route} on {get_path}')
        rendered_names = set(forms[0].inputs().keys())
        declared_required = {k for k in PORTS[route]['fields'] if not k.endswith('?')}
        declared_all = {k.rstrip('?') for k in PORTS[route]['fields']}
        missing_required = declared_required - rendered_names
        extra = rendered_names - declared_all
        require(not missing_required, f'SSR form {route} missing required fields {missing_required}')
        require(not extra, f'SSR form {route} has undeclared fields {extra}')
        checked.append(route)
    return checked


def replay(web_origin, api_origin, home_workspace):
    web = WebClient(web_origin)
    admin = Graph(api_origin, home_workspace)
    ws = 'forms-' + uuid4().hex[:10]
    admin.send('POST', '/api/workspaces', {'name': ws, 'slug': ws}, 201)
    ws_admin = Graph(api_origin, ws)
    _, project = ws_admin.send('POST', '/api/projects', {'name': 'Forms Seed', 'key': 'FRM'}, 201)
    project_id = project['id']
    _, issue = ws_admin.send('POST', '/api/issues', {'projectId': project_id, 'title': 'Attachment Target'}, 201)
    issue_id = issue['id']

    ssr_checked = verify_cold_ssr_forms(web, ws, project_id)
    require(len(ssr_checked) == 6, f'Expected 6 cold SSR form checks, got {len(ssr_checked)}')

    packets = [json.loads(line) for line in (HERE / 'packets.ndjson').read_text().splitlines() if line.strip()]
    wiki_scope = urlencode({'workspace': ws, 'scope': 'workspace'})
    missing_id = 'missing-formal-page'

    project_seq = 0
    for packet in packets:
        case = packet['case']
        route_kind = case['route']
        input_kind = case['input']
        same_origin = case['sameOrigin']
        headers = {'Origin': web_origin if same_origin else 'https://other.invalid'}

        if route_kind == 'Automatic':
            path = '/projects/new'
            if input_kind == 'WrongMedia':
                headers['Content-Type'] = 'text/plain'
                body = b'plain'
            elif input_kind == 'EmptyForm':
                headers['Content-Type'] = 'application/x-www-form-urlencoded'
                body = b''
            else:
                project_seq += 1
                headers['Content-Type'] = 'application/x-www-form-urlencoded'
                body = urlencode({
                    'workspaceSlug': ws,
                    'name': f'Auto Project {project_seq}',
                    'key': f'AP{project_seq}',
                    'description': '',
                }).encode('utf-8')
        elif route_kind == 'Raw':
            path = '/issues/create'
            if input_kind == 'WrongMedia':
                headers['Content-Type'] = 'text/plain'
                body = b'plain'
            elif input_kind == 'EmptyForm':
                headers['Content-Type'] = 'application/x-www-form-urlencoded'
                body = b''
            else:
                headers['Content-Type'] = 'application/x-www-form-urlencoded'
                body = urlencode({
                    'workspaceSlug': ws,
                    'projectId': project_id,
                    'title': 'Formal Raw Issue',
                    'body': '',
                }).encode('utf-8')
        elif route_kind == 'Multi':
            path = '/attachments/upload'
            if input_kind == 'WrongMedia':
                headers['Content-Type'] = 'text/plain'
                body = b'plain'
            elif input_kind == 'EmptyForm':
                headers['Content-Type'] = f'multipart/form-data; boundary={BOUNDARY}'
                body = multipart_body({})
            else:
                headers['Content-Type'] = f'multipart/form-data; boundary={BOUNDARY}'
                body = multipart_body(
                    {'workspaceSlug': ws, 'entityType': 'issue', 'entityId': issue_id},
                    file_field=('file', 'fixture.txt', 'ok'),
                )
        elif route_kind == 'Address':
            path = f'/wiki/{missing_id}/trash?{wiki_scope}'
            if input_kind == 'WrongMedia':
                headers['Content-Type'] = 'text/plain'
                body = b'plain'
            elif input_kind == 'EmptyForm':
                headers['Content-Type'] = 'application/x-www-form-urlencoded'
                body = b''
            else:
                headers['Content-Type'] = 'application/x-www-form-urlencoded'
                body = urlencode({'cascade': 'false'}).encode('utf-8')
        elif route_kind == 'Existing':
            path = f'/wiki/{missing_id}/move?{wiki_scope}'
            if input_kind == 'WrongMedia':
                headers['Content-Type'] = 'text/plain'
                body = b'plain'
            elif input_kind == 'EmptyForm':
                headers['Content-Type'] = 'application/x-www-form-urlencoded'
                body = b''
            else:
                headers['Content-Type'] = 'application/x-www-form-urlencoded'
                body = urlencode({'parentId': ''}).encode('utf-8')
        elif route_kind == 'WikiRaw':
            path = f'/wiki/{missing_id}/attachments/remove?{wiki_scope}'
            if input_kind == 'WrongMedia':
                headers['Content-Type'] = 'text/plain'
                body = b'plain'
            elif input_kind == 'EmptyForm':
                headers['Content-Type'] = 'application/x-www-form-urlencoded'
                body = b''
            else:
                headers['Content-Type'] = 'application/x-www-form-urlencoded'
                body = urlencode({'attachmentId': 'missing-attachment'}).encode('utf-8')
        elif route_kind == 'Draft':
            path = f'/wiki/new?{wiki_scope}'
            if input_kind == 'WrongMedia':
                headers['Content-Type'] = 'text/plain'
                body = b'plain'
            elif input_kind == 'EmptyForm':
                headers['Content-Type'] = 'application/x-www-form-urlencoded'
                body = b''
            else:
                headers['Content-Type'] = 'application/x-www-form-urlencoded'
                body = urlencode({
                    'title': 'Formal Draft Page',
                    'content': 'Body text',
                    'slug': 'formal-draft-page',
                    'intent': 'publish',
                    'baseRevisionId': '',
                    'expectedDraftRevision': '',
                }).encode('utf-8')
        else:
            raise ValueError(f'Unknown handler kind {route_kind}')

        status, resp_headers, resp_body = web.request('POST', path, body, headers)
        observed = classify(route_kind, status, resp_headers, resp_body)
        print(json.dumps({
            'case': case,
            'observed': observed,
            'status': status,
            'path': urlsplit(path).path,
        }, ensure_ascii=False, sort_keys=True, separators=(',', ':')))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--disposable-web', required=True)
    parser.add_argument('--disposable-api', required=True)
    parser.add_argument('--workspace', required=True)
    args = parser.parse_args()
    replay(args.disposable_web, args.disposable_api, args.workspace)


if __name__ == '__main__':
    main()
