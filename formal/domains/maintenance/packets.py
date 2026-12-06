"""Project an explicit schedule from FSL, compare each real cron invocation's durable observations."""
import argparse
import json
from pathlib import Path
import sys


def dump(obj):return json.dumps(obj,sort_keys=True,separators=(',',':'))


def action(name, **params):return {'name':name,'params':params}


SCHEDULE=[action('retentionFault',on=True),action('continuation',to='Invalid'),action('tick'),action('addStray'),
          action('continuation',to='Grants'),action('tick'),action('retentionFault',on=False),action('tick'),action('tick'),action('tick')]


def vectors(d):
    if d['spec']!='ScheduledMaintenance' or d['result']!='conformance':raise ValueError('Wrong model')
    states={dump(s['state']):s['id'] for s in d['states']}; current,=(s['state'] for s in d['states'] if s['depth']==0)
    transitions={(v['state'],dump(v['action'])):v['outcome'] for v in d['vectors']}
    for act in SCHEDULE:
        out=transitions[states[dump(current)],dump(act)]
        if out['kind']!='ok':raise ValueError('Disabled schedule')
        current=out['state'];yield {'action':act,'expect':current}


def expected(state):
    ticks=state['mark']
    return {'oldActivity':{'MoreThanOneDay':10001,'One':1,'Empty':0}[state['activities']], 'futureActivity':1,
            'futureNotice':1,'oldNotice':0 if ticks else 1,'hasEnded':0 if ticks else 1,'liveSession':1,
            'historicalSession':1,'releasedLease':1,'messages':1,'messageStillAttached':0 if ticks else 1,
            'wikiCursor':['cron-w'] if state['wikiCursor'] else [], 'ftsMarked':state['mark'], 'strays':int(state['stray']),
            'oauth':{'Absent':'absent','Invalid':'fixture-invalid','Grants':'grants','Tokens':'tokens'}[state['oauth']],
            'faultInstalled':int(state['blockDelete'])}


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__); cli.add_argument('command',choices=['generate','requests','compare']); cli.add_argument('--vectors',type=Path,default=Path(__file__).with_name('days.ndjson')); args=cli.parse_args()
    if args.command=='generate':
        for row in vectors(json.load(sys.stdin)):print(dump(row))
    else:
        rows=list(map(json.loads,args.vectors.read_text().splitlines()))
        if args.command=='requests':
            for row in rows:print(dump(row['action']))
        else:
            outcomes=list(map(json.loads,sys.stdin))
            if len(rows)!=len(outcomes):raise ValueError('Missing or extra observations')
            for i,(row,actual) in enumerate(zip(rows,outcomes)):
                target=expected(row['expect'])
                if target!=actual:raise ValueError(f'Maintenance mismatch at {i} ({row["action"]}): {target} != {actual}')
            print(f'{len(rows)} maintenance observations including {sum(r["action"]["name"]=="tick" for r in rows)} API-to-Core scheduled invocations matched')
