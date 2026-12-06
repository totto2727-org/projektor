"""Input commands only. Run exclusively against disposable explicit loopback storage."""
import argparse
from http.client import HTTPConnection
import ipaddress
import json
import sys
from urllib.parse import urlsplit
from uuid import uuid4


class Driver:
    def __init__(self, origin, workspace):
        target = urlsplit(origin)
        if target.scheme != 'http' or not ipaddress.ip_address(target.hostname).is_loopback or target.netloc != f'{target.hostname}:{target.port}' or target.path or target.query or target.fragment:
            raise ValueError('Use http://127.0.0.1:PORT with disposable storage')
        self.client = HTTPConnection(target.hostname, target.port, timeout=5)
        self.headers = {'x-workspace-slug': workspace, 'content-type': 'application/json'}

    def http(self, method, path, body=None, status=None):
        self.client.request(method, path, json.dumps(body) if body is not None else None, self.headers)
        reply = self.client.getresponse()
        payload = json.loads(reply.read())
        if status is not None and reply.status != status:
            raise ValueError(f'{method} {path}: expected {status}, got {reply.status}: {payload}')
        return reply.status, payload

    def fixture(self):
        def seed():
            suffix = uuid4().hex[:6].upper()
            _, project = self.http('POST','/api/projects',{'key':'F'+suffix,'name':'FSL '+suffix},201)
            _, issue = self.http('POST','/api/issues',{'projectId':project['id'],'title':'Sprint contract'},201)
            return project['id'], issue['id']
        self.project, self.issue = seed()
        _, self.foreign = seed()
        self.unknown = str(uuid4())
        self.sprint = str(uuid4())

    def command(self, row):
        command, params = row['action']['name'], row['action']['params']
        result, count = 'Init', 0
        if command == 'reset':
            self.fixture()
        elif command == 'create':
            _, value = self.http('POST','/api/sprints',{'projectId':self.project,'name':'Modeled sprint'},201)
            self.sprint, result = value['id'], 'Created'
        else:
            path = '/api/sprints/'+self.sprint
            operations = {'patch':('PATCH',path,{'status':params.get('to','').lower()}), 'complete':('POST',path+'/complete',{}), 'remove':('DELETE',path,None)}
            if command == 'move':
                ids = {'Local':[self.issue], 'LocalAndUnknown':[self.issue,self.unknown], 'LocalAndForeign':[self.issue,self.foreign], 'UnknownOnly':[self.unknown]}
                status, value = self.http('POST',path+'/move-issues',{'issueIds':ids[params['ids']]})
                count = value.get('count',0)
            else:
                if command == 'remove' and not params['deleteOK']:
                    raise ValueError('Store failure injection requires another driver')
                status, value = self.http(*operations[command])
            result = {200:'Ok',400:'Invalid',404:'NotFound'}[status]
        status, sprint = self.http('GET','/api/sprints/'+self.sprint)
        if status not in (200,404):
            raise ValueError(f'Unexpected sprint read status {status}')
        _, issue = self.http('GET','/api/issues/'+self.issue,status=200)
        _, foreign = self.http('GET','/api/issues/'+self.foreign,status=200)
        if issue['id'] != self.issue or foreign['id'] != self.foreign or 'sprint_id' in foreign:
            raise ValueError('Wrong scoped issue, or foreign issue changed')
        if 'sprint_id' in issue and issue['sprint_id'] != self.sprint:
            raise ValueError('Present sprint_id must equal the selected sprint, not null/another ID')
        return {**row, 'actual':{'phase': sprint['status'].capitalize() if status == 200 else 'Missing',
                'assigned': 'sprint_id' in issue, 'count':count,'result':result}}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--disposable-origin', required=True)
    parser.add_argument('--workspace', required=True)
    args = parser.parse_args()
    app = Driver(args.disposable_origin,args.workspace)
    try:
        for line in sys.stdin:
            print(json.dumps(app.command(json.loads(line)),sort_keys=True),flush=True)
    finally:
        app.client.close()
