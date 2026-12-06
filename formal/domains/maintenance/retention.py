"""One local retention pass. Input and output are JSON snapshots, not SQL statements.

A category's input row order chooses one legal SQL LIMIT ordering, not a promised
survivor identity. Inject completed chunk counts before failure to explore legal
partial commits. Pass already normalized finite positive day counts or omit them.
"""
from copy import deepcopy
import json
import math
import sys


DEFAULT_DAYS = {'notifications': 90, 'sessions': 90, 'activity': 365}
CHUNK_ROWS = 500
MAX_CHUNKS = 20


def tick(request):
    database = deepcopy(request['store'])
    completed = request.get('chunksBeforeFailure', {})
    leases = {row['session'] for row in database['leases']}
    for category, fallback in DEFAULT_DAYS.items():
        days = request.get('days', {}).get(category, fallback)
        if not isinstance(days, (int, float)) or not math.isfinite(days) or days <= 0:
            days = fallback
        cutoff = request['epoch'][category] - days * 86400
        def eligible(row):
            if category != 'sessions':
                return row['created'] < cutoff
            return (row['status'] == 'ended' and row.get('ended') is not None and
                    row['ended'] < cutoff and row['id'] not in leases)
        candidates = [row['id'] for row in database[category] if eligible(row)]
        if category == 'sessions':
            if request.get('detachFailed', False):
                continue
            # Detach every matching reference, even when more sessions qualify than can be deleted.
            detached = set(candidates)
            for row in database['references']:
                if row.get('session') in detached:
                    del row['session']
        allowed = completed.get(category, MAX_CHUNKS)
        if type(allowed) is not int or not 0 <= allowed <= MAX_CHUNKS:
            raise ValueError('Invalid number of completed chunks')
        deleted = set(candidates[:CHUNK_ROWS * allowed])
        database[category] = [row for row in database[category] if row['id'] not in deleted]
    return database


def checks():
    now = 1_000_000_000
    epoch = dict.fromkeys(DEFAULT_DAYS, now)
    cutoff = now - 90 * 86400
    req = {'epoch': epoch, 'store': {'activity': [], 'notifications': [], 'sessions': [], 'leases': [], 'references': []}}
    for shift in [-1, 0, 1]:
        req['store']['notifications'].append({'id': str(shift), 'created': cutoff+shift})
    assert [r['id'] for r in tick(req)['notifications']] == ['0', '1']
    req['days'] = {'notifications': 0, 'activity': 0.5}
    req['store']['activity'] = [{'id': str(i), 'created': now - 43201} for i in range(10001)] + [{'id': 'boundary', 'created': now - 43200}]
    req['store']['sessions'] = [{'id': str(i), 'status': 'ended', 'ended': cutoff-1} for i in range(10003)]
    req['store']['sessions'] += [{'id': 'active', 'status': 'active', 'ended': cutoff-1}, {'id': 'missing', 'status': 'ended'}]
    req['store']['leases'] = [{'session':'0','released':True}, {'session':'1','released':False}]
    req['store']['references'] = [{'session': str(i), 'extra': 'untouched'} for i in range(10003)]
    req['chunksBeforeFailure'] = {'activity': 1}
    result=tick(req)
    assert len(result['activity']) == 9502 and len(result['sessions']) == 5
    assert sum('session' in row for row in result['references']) == 2
    assert result['references'][-1] == {'extra':'untouched'} and result['leases'] == req['store']['leases']
    assert result['notifications'] == req['store']['notifications'][1:]
    req['detachFailed']=True
    assert tick(req)['sessions'] == req['store']['sessions'] and tick(req)['references'] == req['store']['references']
    print('Retention reference: strict/fractional time, chunk failure, whole-set detachment, historical leases and category independence checked')


if __name__ == '__main__':
    if sys.argv[1:] == ['check']:
        checks()
    else:
        for line in sys.stdin:
            print(json.dumps(tick(json.loads(line)), sort_keys=True))
