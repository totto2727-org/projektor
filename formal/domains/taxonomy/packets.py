"""Select two independent command histories from reachable FSL transitions."""
import json
import sys


def a(name, **params):
    return {'name':name,'params':params}


def schedule(kind):
    create=lambda on:a('create',makeDefault=on,insertOK=True)
    promote=lambda on:a('promote',on=on,writeOK=True)
    assign=lambda on:a('assign',on=on)
    move=lambda to:a('reclass',to=to,writeOK=True)
    yield a('fixture',family=kind)
    if kind=='Status':
        yield from [create(False),create(True),a('clearAppearance'),promote(True),a('remove'),assign(True),a('mark'),move('Done'),move('Open'),move('Cancelled'),promote(False),a('remove'),assign(False),a('remove'),a('remove')]
    else:
        yield from [create(True),a('clearAppearance'),assign(True),a('remove'),assign(False),a('remove'),a('remove'),create(False),promote(True),promote(False),a('remove')]


def compact(row): return json.dumps(row,separators=(',',':'),sort_keys=True)


def generate(source):
    if source['spec']!='TaskTaxonomy' or source['result']!='conformance': raise ValueError('Wrong model')
    states={compact(s['state']):s['id'] for s in source['states']}
    edges={(v['state'],compact(v['action'])):v['outcome'] for v in source['vectors']}
    for family in ['Status','Type']:
        state_id='s0'
        for action in schedule(family):
            edge=edges[state_id,compact(action)]
            if edge['kind']!='ok': raise ValueError(action)
            yield {'scenario':family,'action':action,'expect':edge['state']}
            state_id=states[compact(edge['state'])]


if __name__=='__main__':
    for row in generate(json.load(sys.stdin)): print(compact(row))
