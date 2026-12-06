"""Concretize the finite FSL capability/lookup/preflight model using every built-in tool descriptor."""
import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import sys
from reference import catalog, compact, observe, problems
HERE=Path(__file__).resolve().parent
SCOPES={'Human':None,'Empty':[],'Reader':['read'],'Writer':['write'],'All':['*']}


def ordering(lines):
    table={}
    def descend(schema,orders,path):
        props=schema.get('properties',{})
        if len(props)>1:orders[path]=list(props)
        for k,v in props.items():descend(v,orders,path+'/'+k)
        if isinstance(schema.get('items'),dict):descend(schema['items'],orders,path+'/*')
    for line in lines:
        if 'PROJEKTOR_INTERFACE ' not in line:continue
        row=json.loads(line.partition('PROJEKTOR_INTERFACE ')[2]);name=row['id']
        if row['family']=='mcp':
            if name in table:raise ValueError('Duplicate descriptor')
            orders={};descend(row['value']['inputSchema'],orders,'');table[name]=orders
    return {k:v for k,v in sorted(table.items()) if v}


def decisions(d):
    if (d['spec'],d['result'])!=('ToolAdmission','conformance'):raise ValueError('Unexpected FSL model')
    initial,=[s['id'] for s in d['states'] if s['depth']==0];rows={}
    for v in d['vectors']:
        if v['state']==initial:
            p=v['action']['params'];rows[p['actor'],p['name'],p['argumentsOK']]=v['outcome']['state']['decision']
    if len(rows)!=40:raise ValueError('Incomplete FSL cross product')
    return rows


def good(s):
    if s.get('enum'):return s['enum'][0]
    t=s.get('type');t=t[0] if isinstance(t,list) else t
    if t=='object':return {k:good(s.get('properties',{}).get(k,{})) for k in s.get('required',[])}
    if t=='array':return [good(s.get('items',{})) for _ in range(s.get('minItems',0))]
    if t=='boolean':return True
    if t in ('integer','number'):return max(s.get('minimum',0),0)
    return 'x'*max(1,s.get('minLength',0))


def alternatives(s):
    yield None
    t=s.get('type')
    if 'oneOf' in s:yield {'fixture':'unhandled-branch'};yield 7
    if t=='string' or 'enum' in s:
        yield 1;yield '';yield 'not-an-enum';yield from s.get('enum',[])
        if 'maxLength' in s:
            n=s['maxLength'];yield 'x'*n;yield 'x'*(n+1);yield '😀'*(n//2+1)
    elif t in ('number','integer'):
        yield from [True,'12',' 12.0 ','1.5','+1','1e2','１０','']
        if 'minimum' in s:yield s['minimum']-1;yield s['minimum']
    elif t=='boolean':yield from [0,1,'true','false','1','0','','False']
    elif t=='array':
        yield False;yield [];yield [None];yield [good(s.get('items',{}))]
        if 'maxItems' in s:yield [good(s.get('items',{}))]*(s['maxItems']+1)
    elif t=='object':yield [];yield {};yield {'extra':True}
    elif isinstance(t,list):yield from [0,'x',[],{},False]


def cases(name,schema):
    req=good(schema);props=schema.get('properties',{});inputs=[('Writer',{**req,'formalUnknownField':True})]
    for actor in SCOPES:inputs.extend([(actor,req),(actor,{})])
    inputs.append(('Writer',{k:False for k in props}))
    for k in schema.get('required',[]):inputs.append(('Writer',{n:v for n,v in req.items() if n!=k}))
    for k,s in props.items():inputs.extend(('Writer',{**req,k:v}) for v in alternatives(s))
    seen=set()
    for a,obj in inputs:
        row={'name':name,'arguments':obj}
        if SCOPES[a] is not None:row['scopes']=SCOPES[a]
        key=compact(row)
        if key not in seen:seen.add(key);yield a,row


def packets(matrix):
    schemas,order=catalog()
    for name,schema in sorted({**schemas,'get_formal_unregistered':{'type':'object'},'formal_unregistered':{'type':'object'}}.items()):
        read=name.startswith(('list_','get_','search_')) or name=='wiki_tree';label=('Read' if read else 'Write')+('Known' if name in schemas else 'Unknown')
        for actor,r in cases(name,schema):
            valid=not problems(name,schema,r['arguments'],order);actual=observe(r,schemas,order)
            if matrix[actor,label,valid]!=actual['decision']:raise ValueError('Concrete reference diverged from FSL')
            yield r,actual


def manifest(pairs):
    stats={}
    for r,e in pairs:
        count,hash_=stats.setdefault(r['name'],(Counter(),sha256()));count[e['decision']]+=1;hash_.update((compact(r)+'\n'+compact(e)+'\n').encode())
    for name,(counts,hash_) in sorted(stats.items()):yield {'name':name,'decisions':dict(sorted(counts.items())),'sha256':hash_.hexdigest()}


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('command',choices=['order','matrix','requests','compare','manifest']);p.add_argument('--matrix',type=Path,default=HERE/'classes.ndjson');a=p.parse_args()
    if a.command=='order':
        for key, paths in ordering(sys.stdin).items():print(compact({'name':key,'order':paths}))
    elif a.command=='matrix':
        for (actor,name,valid),out in sorted(decisions(json.load(sys.stdin)).items()):print(compact([actor,name,valid,out]))
    else:
        transition={(a,n,v):d for a,n,v,d in map(json.loads,a.matrix.read_text().splitlines())};rows=list(packets(transition))
        if a.command=='requests':
            for req,_ in rows:print(compact(req))
        elif a.command=='manifest':
            for row in manifest(rows):print(compact(row))
        else:
            obs=list(map(json.loads,sys.stdin))
            if len(obs)!=len(rows):raise ValueError('Missing or extra tool checks')
            for i,((req,exp),got) in enumerate(zip(rows,obs)):
                if got!=exp:raise ValueError(f'Admission mismatch #{i}, tool {req["name"]}: {exp} != {got}')
            print(f'{len(rows)} capability-and-argument observations across {len(catalog()[0])} registered tools and two unregistered names matched')
