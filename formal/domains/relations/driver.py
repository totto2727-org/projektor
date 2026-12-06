"""Send only the two-issue graph commands to a disposable local HTTP implementation."""
import argparse
from http.client import HTTPConnection
import ipaddress
import json
import sys
from urllib.parse import urlsplit
from uuid import uuid4


WIRE = {'Blocks': 'blocks', 'BlockedBy': 'blocked_by', 'RelatesTo': 'relates_to', 'Duplicates': 'duplicates'}
INVERSE = {'blocks': 'blocked_by', 'blocked_by': 'blocks', 'relates_to': 'relates_to', 'duplicates': 'duplicates'}


class Graph:
    def __init__(self, origin, workspace):
        location = urlsplit(origin)
        if (location.scheme != 'http' or not ipaddress.ip_address(location.hostname).is_loopback
                or location.netloc != f'{location.hostname}:{location.port}' or location.path or location.query or location.fragment):
            raise ValueError('A disposable loopback HTTP target is required')
        self.client = HTTPConnection(location.hostname, location.port, timeout=5)
        self.headers = {'x-workspace-slug': workspace, 'content-type': 'application/json'}

    def send(self, method, path, payload=None, expected=None):
        self.client.request(method, path, json.dumps(payload) if payload is not None else None, self.headers)
        response = self.client.getresponse()
        data = json.loads(response.read())
        if expected is not None and response.status != expected:
            raise ValueError(f'Unexpected {response.status} from {method} {path}, expected {expected}')
        return response.status, data

    def setup(self):
        self.key = 'F' + uuid4().hex[:6].upper()
        _, project = self.send('POST', '/api/projects', {'name': self.key, 'key': self.key}, 201)
        self.issues = {}
        self.observed_ids = {}
        for label in ('A', 'B', 'C'):
            _, result = self.send('POST', '/api/issues', {'title': label, 'projectId': project['id']}, 201)
            self.issues[label] = result['id']
        self.missing = str(uuid4())

    def issue_path(self, label):
        return '/api/issues/' + self.issues[label]

    def observe(self):
        # Capture both perspectives independently after every operation, using
        # issue detail as well as the dedicated list. Empty is not missing.
        observed = {}
        alive = {}
        for label in self.issues:
            path = self.issue_path(label)
            status, issue = self.send('GET', path)
            if status == 404 and label == 'A':
                alive[label] = False
                continue
            if status != 200 or issue['id'] != self.issues[label] or issue['title'] != label:
                raise ValueError(f'Unexpected fixture issue state: {label} ({status})')
            alive[label] = True
            _, links = self.send('GET', path + '/links', expected=200)
            if links != issue['links']:
                raise ValueError(f'Detail and link query disagree for {label}')
            for row in links:
                other = {'A': 'B', 'B': 'A'}.get(label)
                if other is None or row['linkedIssueId'] != self.issues[other] or row['linkedIssueTitle'] != other:
                    raise ValueError('Unexpected link endpoint or presentation metadata')
                key = (label, row['type'])
                if key in observed or not row['id'] or row['linkedIssueProjectKey'] != self.key:
                    raise ValueError('Invalid duplicate, identity or project projection')
                observed[key] = row['id']
        for (label, kind), id_ in observed.items():
            other = 'B' if label == 'A' else 'A'
            if observed.get((other, INVERSE[kind])) != id_:
                raise ValueError('The opposite endpoint must expose the same edge ID')
        if len(set(observed.values())) * 2 != len(observed):
            raise ValueError('Distinct edge kinds or directions share an identity')
        self.observed_ids.update(observed)
        return {'aExists': alive['A'], 'ab': ('A','blocks') in observed, 'ba': ('B','blocks') in observed,
                'related': ('A','relates_to') in observed, 'duplicate': ('A','duplicates') in observed}

    def command(self, row):
        operation = row['action']['name']
        args = row['action']['params']
        created_id = None
        if operation == 'reset':
            self.setup()
            result = 'Init'
        elif operation == 'deleteA':
            self.send('DELETE', self.issue_path('A'), expected=200)
            result = 'Deleted'
        else:
            source, target = ('B','A') if args['reverse'] else ('A','B')
            path = self.issue_path(source) + '/links'
            kind = WIRE[args['kind']]
            if operation == 'add':
                shape = args['shape']
                destination = self.issues[source] if shape == 'SelfTarget' else self.missing if shape == 'UnknownTarget' else self.issues[target]
                payload = {'type':kind,'targetIssueId':destination}
                if shape == 'ExtraSource':
                    payload['sourceIssueId'] = self.issues['C']
                status, data = self.send('POST', path, payload)
                result = {201:'Created',400:'Invalid',404:'NotFound',409:'Conflict'}[status]
                if status == 201:
                    created_id = data['id']
            elif operation == 'remove':
                link_id = self.observed_ids.get((source,kind), self.missing)
                status, data = self.send('DELETE', path + '/' + link_id)
                result = {200:'Deleted',404:'NotFound'}[status]
                if status == 200 and data != {'ok':True}:
                    raise ValueError('Unexpected delete reply')
            else:
                raise ValueError(f'Unknown operation {operation}')
        actual = self.observe()
        if created_id is not None and self.observed_ids[source,kind] != created_id:
            raise ValueError('Create and subsequent reads returned different IDs')
        return {**row,'actual':{**actual,'outcome':result}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--disposable-origin', required=True)
    parser.add_argument('--workspace', required=True)
    args = parser.parse_args()
    graph = Graph(args.disposable_origin, args.workspace)
    try:
        for line in sys.stdin:
            print(json.dumps(graph.command(json.loads(line)),sort_keys=True),flush=True)
    finally:
        graph.client.close()
