"""Replay taxonomy mutations on a disposable HTTP implementation, observing both catalogs, issues and reviews."""
import argparse
import json
from pathlib import Path
import sys
from uuid import uuid4

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'relations'))
from driver import Graph
sys.path.insert(0,str(ROOT/'identity'))
from discover import Discovery

KEY='catalog_row'
NAME='Formal row'
PATH={'Status':'/api/task-statuses','Type':'/api/task-types'}
INITIAL={'Status':'backlog','Type':'task'}
CATEGORY={'Open':'in_progress','Done':'done','Cancelled':'cancelled'}
SEEDS={'Type':['Epic','Story','Task','Bug'],'Status':['Backlog','Todo','In Progress','In Review','Done','Cancelled']}


def demand(ok, message):
    if not ok: raise ValueError(message)


def base_rows(kind, default):
    rows=[]
    for pos,name in enumerate(SEEDS[kind],1):
        key=name.lower().replace(' ','_')
        row={'key':key,'name':name,'position':pos,'is_default':int(key==INITIAL[kind] and default)}
        if kind=='Status': row.update(category=['todo','todo','in_progress','in_progress','done','cancelled'][pos-1],is_review_step=int(pos==4))
        rows.append(row)
    return rows


class Taxonomy:
    def __init__(self,origin,workspace):
        self.graph=Graph(origin,workspace)
        self.origin=origin
        self.home=workspace
        self.discovery=None

    def set_review(self,label):
        return self.graph.send('PATCH','/api/files/'+self.files[label]+'/review-status',{'issueId':self.issues[label],'action':{'kind':'set','status':'fixing'}},200)

    def setup(self,kind):
        self.kind=kind
        self.path=PATH[kind]
        self.graph.headers['x-workspace-slug']=self.home
        slug='taxonomy-'+uuid4().hex[:10]
        self.ws=self.graph.send('POST','/api/workspaces',{'name':slug,'slug':slug},201)[1]['id']
        self.graph.headers['x-workspace-slug']=slug
        self.known={}
        self.chosen=str(uuid4())
        self.sibling='Type' if kind=='Status' else 'Status'
        other=self.graph.send('POST',PATH[self.sibling],{'key':KEY,'name':'Other catalog',**({'category':'todo'} if self.sibling=='Status' else {})},201)[1]
        self.sibling_id=other['id']
        project=self.graph.send('POST','/api/projects',{'key':'CAT','name':'Catalog'},201)[1]['id']
        self.issues={};self.files={}
        for label in ['Tracked','Control']:
            self.issues[label]=self.graph.send('POST','/api/issues',{'title':label,'projectId':project},201)[1]['id']
            self.files[label]=self.graph.send('POST','/api/files/links',{'entityType':'issue','entityId':self.issues[label],'kind':'url','url':'https://example.invalid/catalog'},201)[1]['id']
        self.set_review('Control')
        if self.discovery: self.discovery.conn.close()
        self.discovery=Discovery(self.origin,slug);self.discovery.setup()

    def catalog(self,kind):
        rows=self.discovery.send('GET',PATH[kind])
        ids={r['key']:r['id'] for r in rows}
        demand(len(ids)==len(rows)==len(set(ids.values())) and all(r['workspace_id']==self.ws and r['id'] for r in rows),'Catalog identity/workspace mismatch')
        for key,id_ in ids.items():
            if key!=KEY: demand(self.known.setdefault((kind,key),id_)==id_,'Seed ID changed')
        return rows,[{k:v for k,v in row.items() if k not in ('id','workspace_id')} for row in rows]

    def observe(self,result,via_mcp):
        rows,normalized=self.catalog(self.kind)
        if via_mcp:
            tool={'Status':'list_task_statuses','Type':'list_task_types'}[self.kind]
            mcp=self.discovery.rpc('tools/call',{'name':tool,'arguments':{}})
            text,=mcp['result']['content']
            demand(not mcp['result'].get('isError') and json.loads(text['text'])==rows,'Read-scoped MCP list differs from REST')
        siblings,snorm=self.catalog(self.sibling)
        sibling={'key':KEY,'name':'Other catalog','position':0,'is_default':0}
        if self.sibling=='Status': sibling.update(category='todo',is_review_step=0)
        demand(siblings[0]['id']==self.sibling_id and snorm==[sibling]+base_rows(self.sibling,True),'Sibling namespace changed')
        seed=next(r for r in rows if r['key']==INITIAL[self.kind]);seed_default=seed['is_default']==1
        self.seed=seed['id']
        custom=[r for r in rows if r['key']==KEY]
        slot='Missing';bucket='Open';decorated=False;expected=[]
        if custom:
            row,=custom
            demand(row['id']==self.chosen,'Returned/queried row identity differs')
            slot='DefaultRow' if row['is_default']==1 else 'Ordinary'
            decorated='color' in row
            wire={'key':KEY,'name':NAME,'position':0,'is_default':int(slot=='DefaultRow')}
            if decorated: wire['color']='amber'
            if self.kind=='Type' and decorated: wire['icon']='star'
            if self.kind=='Status':
                bucket=next(k for k,v in CATEGORY.items() if v==row['category'])
                wire.update(category=CATEGORY[bucket],is_review_step=0)
            expected.append(wire)
        demand(normalized==expected+base_rows(self.kind,seed_default),f'Unexpected catalog contents/order {normalized!r}')
        for label,issue_id in self.issues.items():
            issue=self.discovery.send('GET','/api/issues/'+issue_id)
            meta=self.discovery.send('GET','/api/files/'+self.files[label]+'/metadata')
            demand(meta['kind']=='url' and meta['id']==self.files[label] and issue['title']==label,'Issue/attachment identity mismatch')
            selected=issue[self.kind.lower()+'_key']==KEY
            for family in ['Status','Type']:
                custom_selected=family==self.kind and selected
                field=family.lower();key=KEY if custom_selected else INITIAL[family]
                demand(issue[field+'_id']==(self.chosen if custom_selected else self.known[family,key]) and issue[field+'_key']==key and issue[field+'_name']==(NAME if custom_selected else key.title()),'Issue reference / name mismatch')
            demand(issue['status_category']==(CATEGORY[bucket] if self.kind=='Status' and selected else 'todo'),'Incorrect joined issue category')
            if label=='Control': demand(not selected and meta.get('reviewStatus')=='fixing','Control issue/attachment changed')
            else: attached=selected;review={'fixing':'Fixing','done':'Finished'}[meta['reviewStatus']] if 'reviewStatus' in meta else 'Unset'
        return dict(kind=self.kind,row=slot,bucket=bucket,decorated=decorated,seedDefault=seed_default,attached=attached,review=review,result=result)

    def command(self,row):
        act=row['action']['name'];args=row['action']['params']
        if act=='fixture': self.setup(args['family']);result='Init'
        else:
            status,data=self.mutate(act,args)
            noun='Task '+self.kind.lower()
            if status==409:
                result={f"{noun} key '{KEY}' already exists":'Duplicate',f'{noun} is in use by one or more issues':'InUse','Cannot delete the default task status':'ProtectedDefault'}[data['error']]
            elif status==404 and data=={'error':noun+' not found'}: result='Absent'
            elif status==201 and act=='create':
                self.chosen=data['id'];demand(data=={'id':self.chosen,'key':KEY,'name':NAME},'Wrong creation fields');result='Created'
            elif status==200 and data=={'ok':True}: result='Ok'
            else: raise ValueError(f'Unexpected {act} response {status} {data}')
        return {**row,'actual':self.observe(result,act in ('fixture','clearAppearance','reclass','remove'))}

    def mutate(self,act,args):
        path=self.path+'/'+self.chosen
        demand(act in {'create','assign','mark','remove','promote','reclass','clearAppearance'},'Unknown taxonomy operation')
        demand(args.get('insertOK',True) and args.get('writeOK',True),'Use the native fault fixture, not the HTTP driver, to inject a storage failure')
        if act=='create': return self.graph.send('POST',self.path,{'key':KEY,'name':NAME,'color':'amber','isDefault':args['makeDefault'],**({'category':'in_progress'} if self.kind=='Status' else {'icon':'star'})})
        if act=='assign': return self.graph.send('PATCH','/api/issues/'+self.issues['Tracked'],{self.kind.lower()+'Id':self.chosen if args['on'] else self.seed})
        if act=='mark': return self.set_review('Tracked')
        if act=='remove': return self.graph.send('DELETE',path)
        body=({'isDefault':args['on']} if act=='promote' else {'category':CATEGORY[args['to']]} if act=='reclass' else {'clear':['color'] if self.kind=='Status' else ['color','icon']})
        return self.graph.send('PATCH',path,body)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--disposable-origin',required=True);parser.add_argument('--workspace',required=True)
    args=parser.parse_args(); target=Taxonomy(args.disposable_origin,args.workspace)
    try:
        for line in sys.stdin: print(json.dumps(target.command(json.loads(line)),sort_keys=True),flush=True)
    finally:
        target.graph.client.close()
        if target.discovery: target.discovery.conn.close()
