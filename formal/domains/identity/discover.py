"""Portable read-only discovery/conditional-workflow adapter after a local disposable credential setup."""
import argparse
import hashlib
from http.client import HTTPConnection
import ipaddress
import json
from pathlib import Path
import sys
import time
from urllib.parse import urlsplit, urlencode


PROTOCOL='2026-07-28'


class Discovery:
    def __init__(self, origin, workspace):
        dest = urlsplit(origin)
        if dest.scheme != 'http' or not ipaddress.ip_address(dest.hostname).is_loopback or dest.netloc != f'{dest.hostname}:{dest.port}' or dest.path or dest.query or dest.fragment:
            raise ValueError('A disposable loopback HTTP service is required')
        self.conn=HTTPConnection(dest.hostname,dest.port,timeout=5)
        self.workspace=workspace
        self.headers={'content-type':'application/json','x-workspace-slug':workspace}
        self.known={r['id']:r['value'] for line in Path('formal/interfaces.ndjson').read_text().splitlines() for r in [json.loads(line)] if r['family']=='mcp'}
        self.canonical = json.loads(Path(__file__).with_name('workflow.json').read_text())
        self.cached=None

    def send(self, method, path, data=None, headers=None, status=200):
        self.conn.request(method,path,None if data is None else json.dumps(data),{**self.headers,**(headers or {})})
        response=self.conn.getresponse(); body=response.read()
        if response.status!=status:
            raise ValueError(f'{method} {path.split("?")[0]}: expected status {status}, got {response.status}')
        return json.loads(body)

    def setup(self):
        me=self.send('GET','/auth/me')
        ws,=[w for w in me['workspaces'] if w['slug']==self.workspace]
        self.path='/mcp/'+ws['id']
        token=self.send('POST','/auth/tokens',{'name':'Portable discovery fixture','workspaceId':ws['id'],'scopes':['read'],'expiresAt':int(time.time())+600},status=201)['token']
        self.headers['authorization']='Bearer '+token

    def rpc(self, method, params, query=''):
        params={**params,'_meta':{'io.modelcontextprotocol/protocolVersion':PROTOCOL,'io.modelcontextprotocol/clientCapabilities':{}}}
        headers={'MCP-Protocol-Version':PROTOCOL,'Mcp-Method':method,'Accept':'application/json, text/event-stream'}
        if 'name' in params: headers['Mcp-Name']=params['name']
        result=self.send('POST',self.path+query,{'jsonrpc':'2.0','id':1,'method':method,'params':params},headers)
        if result.get('id') != 1 or result.get('jsonrpc') != '2.0':
            raise ValueError('Mismatched MCP response envelope')
        return result

    def listing(self, domains):
        query='' if domains is None else '?'+urlencode({'domains':domains})
        rpc=self.rpc('tools/list',{},query)
        if 'error' in rpc:
            if rpc['error']['code'] != -32602:
                raise ValueError(f'Unexpected MCP discovery error {rpc["error"]["code"]}')
            return 'InvalidParams'
        expected={n:v for n,v in self.known.items() if not domains or v['domain'] in domains.split(',')}
        tools=rpc['result']['tools']; actual={t['name']:t for t in tools}
        if len(tools)!=len(actual) or set(actual)!=set(expected):
            raise ValueError(f'Wrong tools in domains={domains}: {set(actual)^set(expected)}')
        for name, descriptor in actual.items():
            registered = expected[name]
            annotations = {'destructiveHint':True, 'idempotentHint':False, **registered['annotations']}
            projected = {'name':name, 'description':registered['description'],
                         'inputSchema':registered['inputSchema'], 'annotations':annotations}
            if descriptor != projected:
                raise ValueError(f'MCP discovery differs from the public {name} contract')
        return 'AllDescriptors' if not domains else 'SelectedDescriptors'

    def command(self,row):
        action=row['action']; args=action['params']; filter_=args.get('filter')
        domains={'Everything':None,'OneDomain':'issues,issues','TwoDomains':'wiki,issues','Unrecognized':'issues,unknown-domain'}
        if action['name']=='reset':
            self.setup(); result='Init'
        elif action['name']=='list':
            result=self.listing(domains[filter_])
            if filter_=='Everything':
                # Check each catalog partition, not just that list(all) has the right count.
                for domain in sorted({v['domain'] for v in self.known.values()}):
                    if self.listing(domain)!='SelectedDescriptors': raise ValueError(f'Unexpected empty slice {domain}')
                self.listing('')
        else:
            kv={'Absent':{},'Different':{'ifVersion':'different'},'Same':{'ifVersion':self.cached['version']} if self.cached else {}}[args['version']]
            if args['surface']=='Rest':
                payload=self.send('GET','/api/workflow'+('?' + urlencode(kv) if kv else ''))
            else:
                groups=domains[filter_]
                wire=self.rpc('tools/call',{'name':'get_workflow','arguments':kv},'?'+urlencode({'domains':groups}) if groups else '')
                text,=wire['result']['content']; payload=json.loads(text['text'])
            if 'unchanged' in payload:
                if self.cached is None or payload != {'unchanged':True,'version':self.cached['version']}:
                    raise ValueError('Invalid workflow cache reply')
                result='Unchanged'
            else:
                doc={k:payload[k] for k in ('title','description','content')}
                version=hashlib.sha256(json.dumps(doc,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()[:12]
                if doc != self.canonical or payload != {**doc,'version':version} or (self.cached and payload != self.cached):
                    raise ValueError('Workflow hash, content, or transport parity mismatch')
                self.cached=payload;result='FullDocument'
        return {**row,'actual':{'cached':self.cached is not None,'result':result}}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--disposable-origin',required=True); parser.add_argument('--workspace',required=True)
    args=parser.parse_args(); d=Discovery(args.disposable_origin,args.workspace)
    try:
        for line in sys.stdin: print(json.dumps(d.command(json.loads(line)),sort_keys=True),flush=True)
    finally: d.conn.close()
