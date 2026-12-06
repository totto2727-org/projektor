"""Keep candidate input independent from the FSL oracle; instantiate all declared relationship edges."""
import argparse
import json
from pathlib import Path
import sys

ROOT=Path(__file__).parent
RULES={'CASCADE':'Cascade','SET NULL':'ClearReference','NO ACTION':'Deny'}
SHAPES={'Linked':{'parent':True,'child':True,'reference':'original'},'BothGone':{'parent':False,'child':False,'reference':'absent-row'},
        'Cleared':{'parent':False,'child':True,'reference':'sql-null'},'ParentGone':{'parent':False,'child':True,'reference':'original'}}


def key(value):return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'))

def cases(schema):
    for r in schema:
        for fk in r['foreignKeys']:
            child_col,=fk['columns'];parent_key,=fk['references']
            yield {'child':r['table'],'column':child_col,'parent':fk['table'],'key':parent_key}, RULES[fk['onDelete']]
    # A polymorphic type/id pair is intentionally not a SQLite FK. Business deletion may have additional effects.
    yield {'child':'attachments','column':'entity_id','parent':'issues','key':'id'},'NoForeignKey'

def plans(source):
    if source['spec']!='PersistenceBoundary' or source['result']!='conformance': raise ValueError('Wrong model')
    initial,=[s['state'] for s in source['states'] if s['depth']==0]
    ids={key(s['state']):s['id'] for s in source['states']}; vec={(v['state'],v['action']['name'],key(v['action']['params'])):v['outcome'] for v in source['vectors']}
    for rule in [*RULES.values(),'NoForeignKey']:
        for ending in ['Commit','Rollback','Reopen']:
            state=initial
            actions=[('seed',{'chosen':rule}),('deleteParent',{})]
            if ending!='Reopen': actions.append(('endTxn',{'commit':ending=='Commit'}))
            actions.append(('reopen',{}))
            checks=[]
            for name,params in actions:
                next_state=vec[ids[key(state)],name,key(params)]
                if next_state['kind']!='ok': raise ValueError(f'Disabled {name}')
                state=next_state['state'];checks.append(dict(outcome=state['result'],visible=SHAPES[state['visible']],durable=SHAPES[state['durable']]))
            yield {'rule':rule,'ending':ending,'expect':checks}

def requests():
    schema=[json.loads(x) for x in (ROOT/'schema.ndjson').read_text().splitlines()]
    golden=[json.loads(x) for x in (ROOT/'outcomes.ndjson').read_text().splitlines()]
    for edge,rule in cases(schema):
        for row in golden:
            if row['rule']==rule:yield {'edge':edge,'ending':row['ending']},row['expect']

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('command',choices=['generate','requests','compare']);args=p.parse_args()
    if args.command=='generate':
        for row in plans(json.load(sys.stdin)):print(key(row))
    elif args.command=='requests':
        for case,_ in requests(): print(key(case))
    else:
        expected={key(case):observations for case,observations in requests()};seen=set();count=0
        for line in sys.stdin:
            actual=json.loads(line);case=key(actual['case'])
            if case in seen or case not in expected or key(actual['observations'])!=key(expected[case]):sys.exit('Persistence mismatch: '+case)
            seen.add(case);count+=len(actual['observations'])
        if seen!=expected.keys():sys.exit('Incomplete persistence observation set')
        print(f'{len(seen)} relationship schedules and {count} transaction observations matched')
