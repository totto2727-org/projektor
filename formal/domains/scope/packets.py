"""Build a two-workspace FSL matrix, expand aliases at the boundary, and compare independently defined snapshots."""
import argparse
from collections import Counter
import json
from pathlib import Path
import sys
from urllib.parse import urlencode

from reference import observe


POLICIES = ('Both','NoGrantX','OnlyA','OnlyB','Neither')
ROOT='https://fixture.invalid'
USER={'id':'scope-u','email':'scope-test@example.invalid','name':'scope-test'}
AUTH={'kind':'human','method':'dev'}


def dump(v):
    return json.dumps(v,sort_keys=True,separators=(',',':'))


def snapshot(pol):
    workspaces=[]
    if pol in ('Both','NoGrantX','OnlyA'):
        workspaces.append({'id':'scope-a','slug':'alpha','name':'Alpha','role':'member'})
    if pol in ('Both','NoGrantX','OnlyB'):
        workspaces.append({'id':'scope-b','slug':'beta','name':'Beta','role':'admin'})
    specs=[('x','a','Active A','SHARED','active-a',None),('h','a','Archived A','OLD','past','retained'),
           ('y','b','Active B','SHARED','active-b',''),('z','a','No grant','HIDDEN','hidden',None),
           ('t','c','Foreign','OTHER','foreign',None)]
    projects=[{'id':'scope-'+p,'name':name,'key':key,'slug':slug,'description':desc,'workspace_id':'scope-'+w,
               'created_at':1,'updated_at':3 if p=='h' else 2,'archived_at':3 if p=='h' else None}
              for p,w,name,key,slug,desc in specs]
    issues=[{'project_id':'scope-'+p,'status':status,'status_category':category} for p,status,category in
            [('x','backlog',''),('x','backlog','done'),('x','active','todo'),('h','cancelled','')]]
    grants=['scope-h'] if pol=='NoGrantX' else ['scope-h','scope-x']
    return {'user':USER,'auth':AUTH,'workspaces':workspaces,'projects':projects,'issues':issues,'grantedProjects':grants}


def partitions(model):
    if model['spec']!='BrowserSelection' or model['result']!='conformance':
        raise ValueError('Wrong model')
    sources={s['id']:s['state']['policy'] for s in model['states'] if s['state']['result']=='Setup'}
    for vector in model['vectors']:
        action=vector['action']
        if vector['state'] not in sources or action['name']!='query': continue
        if vector['outcome']['kind']!='ok': raise ValueError('Unexpected disabled selection')
        out=vector['outcome']['state']; args=action['params']; pol=sources[vector['state']]
        ws={'AllSpaces':[],'A':['alpha'],'B':['beta'],'WUnknown':['gamma'],'WConflict':['alpha','beta']}[args['w']]
        ps={'NoHint':[],'X':['scope-x'],'H':['past'],'Y':['active-b'],'Shared':['SHARED'],'PUnknown':['hidden'],'PConflict':['past','scope-x']}[args['p']]
        qs=[('workspace',w) for w in ws]+[('project',p) for p in ps]
        opts={'Workspace':{'requireWorkspace':True},'Project':{'requireProject':True},'Optional':{}}[args['need']]
        yield {'policy':pol,'request':{'url':ROOT+'/projects?'+urlencode(qs),'options':opts},'result':out['result'],'widened':out['widened']}


def extras():
    # URL normalization, options overriding query (including empty overrides), and pre-lookup auth.
    for path,opts,label in [('/projects/view?id=past',{},'ProjectH'),('/projects/view/?id=past',{},'ProjectH'),
            ('/projects/view//?id=past',{},'Global'),('/issues?id=past',{},'Global'),
            ('/?project=past&projectId=scope-x',{},'ProjectX'),('/?projectId=&project=past',{},'ProjectH'),
            ('/?project=&project=past&project=past',{},'ProjectH'),('/?project=past&project=x',{'projectHint':''},'Global'),
            ('/?workspace=other&workspace=also',{'workspaceHint':'','requireProject':True},'AmbiguousProject'),
            ('/?workspace=alpha&workspace=alpha&project=SHARED',{},'ProjectX'),('/?workspace=scope-a',{},'DeniedWorkspace'),
            ('/?projectId=past&project=a&project=b',{},'ProjectH'),('/?projectId=SHARED&workspace=alpha',{'projectHint':'active-b'},'MissingProject'),
            ('/?workspace=beta',{'requireWorkspace':True,'requireProject':True},'ProjectY'),
            ('/projects/view?id=a&id=b&project=past',{},'ProjectH'),('/?project=%20',{},'MissingProject'),
            ('/?projectId=a&projectId=b&workspace=alpha&workspace=beta',{},'ProjectParamError')]:
        yield {'policy':'Both','request':{'url':ROOT+path,'options':opts},'result':label}
    yield {'policy':'Both','request':{'url':ROOT+'/?project=a&project=b','headers':[['Authorization','']]},'result':'NotInteractive'}


def classify(out):
    if out['status']!=200:
        m=out['body']['message']
        if m.startswith('Ambiguous '): return 'WorkspaceParamError' if m=='Ambiguous workspace parameter.' else 'ProjectParamError'
        return {'Selected workspace is not accessible.':'DeniedWorkspace','Selected project is not accessible.':'MissingProject',
                'An interactive browser session is required.':'NotInteractive'}[m]
    s=out['body']['selection']; k=s['kind']
    if k=='global':return 'Global'
    if k=='workspace':return 'Workspace'+s['workspace']['id'][-1].upper()
    if k=='project':return 'Project'+s['project']['id'][-1].upper()
    return ('Ambiguous' if s['reason']=='ambiguous' else 'No')+s['target'].capitalize()


def expected(case):
    out=observe(snapshot(case['policy']),case['request'])
    if classify(out)!=case['result']:
        raise ValueError(f'Scope reference disagrees with FSL/adapter example {case}: {out}')
    if 'widened' in case and out['status']==200:
        archived=any(p.get('archived_at') is not None for p in out['body']['projects'])
        if archived!=case['widened']: raise ValueError(f'Wrong catalog: {case}')
    return out


def main():
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument('command',choices=['generate','requests','snapshots','compare']);parser.add_argument('--vectors',type=Path)
    args=parser.parse_args()
    if args.command=='generate':
        rows=[*partitions(json.load(sys.stdin)),*extras()]; rows.sort(key=lambda r:(POLICIES.index(r['policy']),dump(r['request'])))
        if len(rows)!=5*5*7*3+18:raise ValueError('Missing selection partition')
        for row in rows: expected(row);print(dump(row))
        return
    rows=list(map(json.loads,args.vectors.read_text().splitlines()))
    if args.command in ('requests','snapshots'):
        for row in rows:
            fixture = {'snapshot':snapshot(row['policy'])} if args.command=='snapshots' else {'policy':row['policy']}
            print(dump({**fixture,'request':row['request']}))
        return
    actual=list(map(json.loads,sys.stdin));
    if len(actual)!=len(rows):raise ValueError('Wrong record count')
    counts=Counter()
    for row,out in zip(rows,actual):
        if out['status']==200:
            # Membership SQL has no ORDER BY. Project order is specified and is NOT sorted here.
            out['body']['workspaces'].sort(key=lambda w:w['id'])
        if dump(expected(row))!=dump(out):raise ValueError(f'Scope mismatch {row}: {out}')
        counts[classify(out)]+=1
    print(f'{sum(counts.values())} scope replies matched including {len(counts)} distinct outcome classes')


if __name__=='__main__': main()
