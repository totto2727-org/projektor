"""Derive action traces from FSL; check real public wire measurements against object identity and content."""
import argparse
import hashlib
import json
from pathlib import Path
import sys


def action(name, **params):return {'name':name,'params':params}
def dump(obj):return json.dumps(obj,sort_keys=True,separators=(',',':'))
SCHEDULE = [action('head'),action('open',port='Api'),action('open',port='Browser'),action('archive'),action('head'),
            action('close',port='Browser',drain=False),action('close',port='Api',drain=True),action('open',port='Browser'),
            action('open',port='Api'),action('close',port='Api',drain=False),action('close',port='Browser',drain=True),
            action('head'),action('remove'),action('head'),action('open',port='Browser'),action('open',port='Api')]


def vectors(d):
    if (d['spec'],d['result'])!=('BinaryReaders','conformance'):raise ValueError('Wrong model')
    ids={dump(row['state']):row['id'] for row in d['states']}; initial,=(r['state'] for r in d['states'] if r['depth']==0)
    edges={(r['state'],dump(r['action'])):r['outcome'] for r in d['vectors']}
    for kind in ['png','pdf']:
        current=initial
        for act in SCHEDULE:
            result=edges[ids[dump(current)],dump(act)]
            if result['kind']!='ok':raise ValueError(f'Disabled schedule {act}')
            current=result['state'];yield {'kind':kind,'action':act,'state':current}


def expected(row):
    state=row['state'];out=state['out'];kind=row['kind'];png=kind=='png'
    wire={'stored':state['stored'],'archived':state['archived'],'readers':{'Api':state['apiReader'],'Browser':state['webReader']}}
    if out=='NotFound':
        wire['reply']={'status':404,'error':'','length':0} if row['action']['name']=='head' else {'status':404,'error':'Not found'}
    elif out in ('Removed','Archived'):
        wire['reply']={'status':204 if out=='Removed' else 200}
    elif out in ('Prefix','HeadersOnly'):
        wire['reply']={'status':200,'type':'image/png' if png else 'application/octet-stream','disposition':('inline' if png else 'attachment')+'; filename="formal.'+kind+'"','sniff':'nosniff','policy':"sandbox; default-src 'none'"}
        if row['action']['params'].get('port','Browser')=='Browser':wire['reply']['cache']='private, no-store'
        if out=='HeadersOnly':wire['reply']['length']=0
        else:wire['reply']['sha256']=digest(kind,257);wire['reply']['length']=257
    elif out=='Disconnected':wire['reply']={'closed':True,'observed':257}
    elif out=='EndOfFile':wire['reply']={'length':size(kind),'sha256':digest(kind,size(kind))}
    else:raise ValueError('Unknown outcome')
    return wire


def size(kind):return (2 if kind=='png' else 3)*1024*1024+37
def digest(kind,length):return hashlib.sha256(hashlib.shake_256(('projektor.formal.bytes.v1/'+kind).encode()).digest(length)).hexdigest()


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('command',choices=['generate','requests','compare']);parser.add_argument('--vectors',type=Path,default=Path(__file__).with_name('streams.ndjson'));args=parser.parse_args()
    if args.command=='generate':
        for row in vectors(json.load(sys.stdin)):print(dump(row))
    else:
        rows=list(map(json.loads,args.vectors.read_text().splitlines()))
        if args.command=='requests':
            for row in rows:print(dump({k:row[k] for k in ('kind','action')}))
        else:
            actual=list(map(json.loads,sys.stdin))
            if len(actual)!=len(rows):raise ValueError('Missing or extra binary observations')
            for i,(r,a) in enumerate(zip(rows,actual)):
                exp=expected(r)
                if a!=exp:raise ValueError(f'Binary mismatch #{i} {r["kind"]}/{r["action"]}: {exp} != {a}')
            print(f'{len(rows)} binary wire observations matched on API and Web, including independently closed simultaneous HTTP reads')
