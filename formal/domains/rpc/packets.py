"""Project enabled start/origin/finish paths, and compare any implementation's NDJSON observations."""
import argparse
import json
from pathlib import Path
import sys


def key(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'))


OBSERVABLES = {'ValueA':{'success':'CallerA'},'ValueB':{'success':'CallerB'},
               'Expected':{'status':409,'message':'Conflict','kind':'conflict','details':{'resource':'fixture'},'retryAfter':5},
               'SafeOrigin500':{'status':500,'message':'An unexpected error occurred.'},
               'SafeTransport502':{'status':502,'message':'The Core service is temporarily unavailable.'},
               'SafeReply502':{'status':502,'message':'The Core service returned an invalid response.'},
               'Cancelled':{'cancelled':True}}


def packets(artifact):
    if (artifact['spec'], artifact['result']) != ('CoreInvocation', 'conformance'):
        raise ValueError('Expected CoreInvocation conformance')
    state_id = {key(s['state']):s['id'] for s in artifact['states']}
    initial, = [s['id'] for s in artifact['states'] if s['depth'] == 0]
    def children(state, action, side=None):
        for row in artifact['vectors']:
            params = row['action']['params']
            if (row['state'] == state and row['action']['name'] == action and row['outcome']['kind'] == 'ok'
                    and (side is None or params['side'] == side)):
                yield params, row['outcome']['state']
    for start, pending in children(initial,'start'):
        side = start['side']
        for output, sent in children(state_id[key(pending)],'origin',side):
            for delivery, done in children(state_id[key(sent)],'finish',side):
                case = {'side':side,'origin':output['output'],'delivery':delivery['delivery']}
                yield {'case':case,'expect':OBSERVABLES[done['answer']]}


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=('generate','requests','compare'))
    args=parser.parse_args()
    if args.command == 'generate':
        print('\n'.join(map(key, sorted(packets(json.load(sys.stdin)), key=lambda r:key(r['case'])))))
    else:
        baseline=[json.loads(line) for line in Path(__file__).with_name('packets.ndjson').read_text().splitlines()]
        if args.command == 'requests':
            for row in baseline: print(key(row['case']))
        else:
            seen={}
            for line in sys.stdin:
                row=json.loads(line)
                case=key(row['case'])
                if case in seen: sys.exit('Repeated invocation: '+case)
                seen[case]=row['observed']
            expected={key(row['case']):row['expect'] for row in baseline}
            if seen.keys() != expected.keys(): sys.exit('RPC case set differs')
            for case,value in expected.items():
                if key(seen[case]) != key(value): sys.exit(f'RPC mismatch {case}: {seen[case]} != {value}')
            print(f'{len(expected)} RPC observations matched the model')
