"""Public HTTP adapter for two different disposable loopback origins and one pre-provisioned workspace owner."""
import argparse
from contextlib import closing
import hashlib
from http.client import HTTPConnection
import ipaddress
import json
import sys
from urllib.parse import quote, urlsplit
from uuid import uuid4


def address(origin):
    u=urlsplit(origin)
    if (u.scheme!='http' or not ipaddress.ip_address(u.hostname).is_loopback or u.netloc!=f'{u.hostname}:{u.port}' or u.path or u.query or u.fragment):raise ValueError('Expected a disposable loopback HTTP target')
    return u.hostname,u.port


class Wire:
    def __init__(self,api,web,workspace):
        self.host={'Api':address(api),'Browser':address(web)};self.workspace=workspace;self.handles={};self.kind=None
        if self.host['Api']==self.host['Browser']:raise ValueError('Expected independent API and Web origins')
    def send(self,port,method,path,body=None,headers=None):
        conn=HTTPConnection(*self.host[port],timeout=12);h={'x-workspace-slug':self.workspace} if port=='Api' else {}
        try:
            conn.request(method,path,body,{**h,**(headers or {})});return conn,conn.getresponse()
        except BaseException:
            conn.close();raise
    def short(self,method,path,obj=None,body=None,ctype=None):
        data=json.dumps(obj).encode() if obj is not None else body
        conn,r=self.send('Api',method,path,data,{'content-type':ctype or 'application/json'})
        with closing(conn),closing(r):
            raw=r.read();return r.status,json.loads(raw) if raw else None
    def setup(self,kind):
        if self.handles:raise ValueError('Fixture changed with a live stream')
        if kind not in ('png','pdf'):raise ValueError('Unknown fixture type')
        ident='B'+uuid4().hex[:6].upper()
        status,project=self.short('POST','/api/projects',{'name':ident,'key':ident})
        if status!=201:raise ValueError(f'Could not create disposable project: {status}')
        self.project=project['id'];status,issue=self.short('POST','/api/issues',{'title':ident,'projectId':self.project})
        if status!=201:raise ValueError(f'Could not create disposable issue: {status}')
        self.kind=kind;filename='formal.'+kind;media='image/png' if kind=='png' else 'application/pdf'
        payload=hashlib.shake_256(('projektor.formal.bytes.v1/'+kind).encode('ascii')).digest({'png':2097189,'pdf':3145765}[kind]);boundary='formal-'+uuid4().hex
        def part(header,data):return ('--'+boundary+'\r\n'+header+'\r\n\r\n').encode()+data+b'\r\n'
        blob=b''.join([part('Content-Disposition: form-data; name="entity_type"',b'issue'),part('Content-Disposition: form-data; name="entity_id"',issue['id'].encode()),part('Content-Disposition: form-data; name="file"; filename="'+filename+'"\r\nContent-Type: '+media,payload),('--'+boundary+'--\r\n').encode()]);status,row=self.short('POST','/api/files',body=blob,ctype='multipart/form-data; boundary='+boundary)
        if status!=201 or row.get('size')!=len(payload) or row.get('filename')!=filename:raise ValueError(f'Fixture upload failed: {status}')
        self.file=row['id'];self.path='/api/files/'+quote(self.file,safe='')
    def location(self,port):return self.path+('?workspace='+quote(self.workspace,safe='')+'&projectId=irrelevant-download-hint' if port=='Browser' else '')
    def start(self,port,method):
        conn,r=self.send(port,method,self.location(port));retained=False
        try:
            if r.status!=200:
                data=r.read();out={'status':r.status,'error':json.loads(data)['error'] if data else ''}
                if method=='HEAD':out['length']=len(data)
                return out
            out={'status':r.status,'type':r.getheader('Content-Type'),'disposition':r.getheader('Content-Disposition'),'sniff':r.getheader('X-Content-Type-Options'),'policy':r.getheader('Content-Security-Policy')}
            if port=='Browser':out['cache']=r.getheader('Cache-Control')
            if method=='HEAD':out['length']=len(r.read());return out
            prefix=r.read(257);h=hashlib.sha256(prefix);out.update({'length':len(prefix),'sha256':h.hexdigest()});self.handles[port]=(conn,r,h,len(prefix));retained=True;return out
        finally:
            if not retained:r.close();conn.close()
    def stop(self,port,drain):
        conn,r,h,n=self.handles.pop(port)
        with closing(conn),closing(r):
            if not drain:return {'closed':True,'observed':n}
            while True:
                chunk=r.read(32768)
                if not chunk:break
                h.update(chunk);n+=len(chunk)
            return {'length':n,'sha256':h.hexdigest()}
    def command(self,row):
        if row['kind']!=self.kind:self.setup(row['kind'])
        a=row['action'];op=a['name'];p=a['params']
        if op=='head':reply=self.start('Browser','HEAD')
        elif op=='open':reply=self.start(p['port'],'GET')
        elif op=='close':reply=self.stop(p['port'],p['drain'])
        elif op=='archive':reply={'status':self.short('PATCH','/api/projects/'+self.project,{'archived':True})[0]}
        elif op=='remove':reply={'status':self.short('DELETE',self.path)[0]}
        else:raise ValueError(f'Unknown operation {op}')
        status,metadata=self.short('GET',self.path+'/metadata');ok,project=self.short('GET','/api/projects/'+self.project)
        if status not in (200,404) or ok!=200 or project['id']!=self.project or (status==200 and metadata['id']!=self.file):raise ValueError('Unobservable business state')
        return {'reply':reply,'stored':status==200,'archived':project.get('archivedAt') is not None,'readers':{name:name in self.handles for name in self.host}}
    def close(self):
        for port in list(self.handles):self.stop(port,False)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--disposable-api',required=True);parser.add_argument('--disposable-web',required=True);parser.add_argument('--workspace',required=True);args=parser.parse_args();w=Wire(args.disposable_api,args.disposable_web,args.workspace)
    try:
        for line in sys.stdin:print(json.dumps(w.command(json.loads(line)),sort_keys=True),flush=True)
    finally:w.close()
