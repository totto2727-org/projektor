"""Deterministic browser selection over an admitted identity and current storage snapshot (NDJSON)."""
from urllib.parse import parse_qsl, urlsplit
import json
import sys


class Problem(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


def single(query, field):
    values = [v for k,v in query if k == field and v != '']
    if len(set(values)) > 1:
        raise Problem(400, f'Ambiguous {field} parameter.')
    return values[0] if values else None


def by_hint(options, key, read):
    value = options.get(key)
    return value if value is not None else read()


def summaries(snapshot, wide):
    members = {w['id']:w for w in snapshot['workspaces']}
    grants = set(snapshot['grantedProjects']); output = []
    for raw in snapshot['projects']:
        workspace = members.get(raw['workspace_id'])
        if workspace is None or (workspace['role'] not in ('admin','owner') and raw['id'] not in grants):
            continue
        if not wide and raw.get('archived_at') is not None:
            continue
        issues = [i for i in snapshot['issues'] if i['project_id'] == raw['id']
                  and (i.get('status_category') or i['status']) not in ('done','cancelled')]
        output.append({**{k:v for k,v in raw.items() if v is not None}, 'workspace_slug':workspace['slug'],
                       'workspace_name':workspace['name'], 'open_issue_count':len(issues),
                       'backlog_issue_count':sum(i['status']=='backlog' for i in issues)})
    return sorted(output, key=lambda row:(row['workspace_slug'],row['name']))


def need(target, choices):
    return {'kind':'selection-required','target':target,'reason':'ambiguous' if choices else 'empty'}


def select(snapshot, request):
    url = urlsplit(request['url']); query = parse_qsl(url.query, keep_blank_values=True)
    options = request.get('options', {})
    # Preflight computes the project hint before even attempting to resolve a workspace.
    def route_project():
        head = single(query,'projectId') or single(query,'project')
        path = url.path[:-1] if url.path.endswith('/') else url.path
        return head or (single(query,'id') if path == '/projects/view' else None)
    hint = by_hint(options,'projectHint',route_project)
    workspace_hint = by_hint(options,'workspaceHint',lambda:single(query,'workspace'))
    workspaces = snapshot['workspaces']; selected = None
    if workspace_hint:
        matches = [w for w in workspaces if w['slug'] == workspace_hint]
        if len(matches) != 1:
            raise Problem(403, 'Selected workspace is not accessible.')
        selected, = matches
    def matches(row):
        return (selected is None or row['workspace_id']==selected['id']) and (not hint or hint in (row['id'],row['key'],row.get('slug')))
    projects = summaries(snapshot, False)
    if hint and not any(matches(row) for row in projects):
        projects = summaries(snapshot, True)
    if hint or options.get('requireProject'):
        candidates = [row for row in projects if matches(row)]
        if hint and not candidates:
            raise Problem(404, 'Selected project is not accessible.')
        if len(candidates)==1:
            project, = candidates
            workspace, = [w for w in workspaces if (w['id'],w['slug'])==(project['workspace_id'],project['workspace_slug'])]
            chosen = {'kind':'project','workspace':workspace,'project':project}
        else:
            chosen = need('project',candidates)
    elif selected:
        chosen = {'kind':'workspace','workspace':selected}
    elif options.get('requireWorkspace'):
        chosen = {'kind':'workspace','workspace':workspaces[0]} if len(workspaces)==1 else need('workspace',workspaces)
    else:
        chosen = {'kind':'global'}
    return {'user':snapshot['user'],'auth':snapshot['auth'],'workspaces':workspaces,'projects':projects,'selection':chosen}


def observe(snapshot, request):
    if request.get('headers') and any(k.lower()=='authorization' for k,v in request['headers']):
        return {'status':403,'body':{'message':'An interactive browser session is required.'}}
    try:
        return {'status':200,'body':select(snapshot, request)}
    except Problem as exc:
        return {'status':exc.status,'body':{'message':exc.message}}


if __name__=='__main__':
    for line in sys.stdin:
        row=json.loads(line); print(json.dumps(observe(row['snapshot'],row['request'])))
