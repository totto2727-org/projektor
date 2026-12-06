"""Generate representative coercion and rejection pairs from the portable form contracts."""
import argparse
import hashlib
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
RULES = json.loads((HERE / 'rules.json').read_text())
PORTS = [json.loads(line) for line in (HERE / 'ports.ndjson').read_text().splitlines()]

def example(code, name):
    if code.startswith('='):
        return code[1:].split('|')[0]
    rule = RULES[code]
    if rule['kind'] == 'many':
        return ['v' + str(i) for i in range(rule['min'])]
    if code == 'file':
        return {'fileBytes': 1}
    return rule.get('example', name)

def valid(port):
    return {field.rstrip('?'):example(code, field.rstrip('?')) for field,code in port['fields'].items()}

def exchanges(code):
    if code.startswith('='):
        yield from ((literal, True) for literal in code[1:].split('|'))
        yield 'not-a-literal', False
        return
    rule = RULES[code]
    if rule['kind']=='many':
        for length in {1, rule['min']-1, rule['min'],rule['max'],rule['max']+1}:
            yield [str(i) for i in range(length)], rule['min']<=length<=rule['max']
        yield 'single',rule['min']==1
        yield ['x','x'],not rule.get('unique',False)
        yield ['','ok'],False
    elif rule['kind']=='string':
        yield '',not (rule.get('nonblank') or rule.get('min') or rule.get('pattern'))
        yield '  ',not (rule.get('nonblank') or (rule.get('trim') and rule.get('min')) or rule.get('pattern'))
        if 'max' in rule:
            per = 1 if rule.get('unit')=='codepoints' else 2
            n=rule['max']//per
            yield '🐈'*n,True
            yield '🐈'*(n+1),False
        if code=='projectKey':
            yield 'a',False
            yield 'A123456789',True
            yield 'A1234567890',False
    elif code=='expiry':
        yield from [('',True),('001',True),('365',True),('0',False),('366',False),('1.5',False)]
    elif code=='date':
        yield from [('',True),('2023-02-29',False),('2024-1-1',False),('2024-02-29',True)]
    elif code=='url':
        yield from [('local/path',False),('https://example.invalid',True),('mailto:somebody@example.invalid',True)]
    elif code=='uuid':
        yield 'not-an-id',False
    elif code=='origins':
        yield from [('\n  ,',True),('x,'*50,True),('x,'*51,False),('x'*2001,False)]
    elif code=='file':
        yield from [({'fileBytes':0},False),({'fileBytes':1},True)]

def cases():
    for port in PORTS:
        codec=port['codec']
        if codec.startswith('private:') or codec=='none': continue  # checked over HTTP, not a TypeScript export
        base=valid(port)
        def row(case,values,accept):return {'route':port['route'],'codec':codec,'case':case,'fields':values,'accept':accept}
        yield row('all',base,True)
        for key,code in port['fields'].items():
            name=key.rstrip('?'); yield row('omit:'+name,{k:v for k,v in base.items() if k!=name},key.endswith('?'))
            if code not in ('issues','batchReview','batchConvert'):
                yield row('repeat:'+name,{**base,name:[base[name],base[name]]},False)
            for index,(value,ok) in enumerate(exchanges(code)):
                yield row(f'{name}:{index}',{**base,name:value},ok)
        if 'dates-in-order' in port['checks']:yield row('backward',dict(base,end='2024-02-28'),False)
        if 'different-sprints' in port['checks']:yield row('same-sprint',dict(base,targetId=base['sprintId']),False)

def manifest():
    by_route = {}
    for item in cases():
        by_route.setdefault(item['route'], []).append(item)
    for port in sorted(PORTS, key=lambda p: p['route']):
        rows = by_route.get(port['route'], [])
        payload = '\n'.join(json.dumps(r, sort_keys=True, separators=(',', ':'), ensure_ascii=False) for r in rows)
        digest = hashlib.sha256(
            (json.dumps(port, sort_keys=True, separators=(',', ':'), ensure_ascii=False) + '\n' + payload).encode('utf-8')
        ).hexdigest()
        yield {
            'route': port['route'],
            'policy': port['policy'],
            'codec': port['codec'],
            'accepted': sum(1 for r in rows if r['accept']),
            'rejected': sum(1 for r in rows if not r['accept']),
            'sha256': digest,
        }


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--manifest', action='store_true')
    args = parser.parse_args()
    stream = manifest() if args.manifest else cases()
    for item in stream:
        print(json.dumps(item, sort_keys=args.manifest, separators=(',', ':'), ensure_ascii=False))
