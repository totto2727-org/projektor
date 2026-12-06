"""Executable reference over ordinary stored rows, independent of Projektor and FSL state IDs."""
from collections import defaultdict, deque
from copy import deepcopy
import json
import sys


class Catalog:
    def __init__(self,family='Status'):
        self.family=family
        self.rows={'seed':{'default':True,'category':'todo'}}
        self.issue={'reference':'seed','review':None}

    def create(self,key,default,commit):
        if key in self.rows: return 'Duplicate'
        if default:
            for r in self.rows.values(): r['default']=False
        if not commit: return 'WriteFailed'
        self.rows[key]={'default':default,'color':'amber','category':'in_progress'}
        return 'Created'

    def update(self,key,changes,commit):
        if key not in self.rows: return 'Absent'
        if not commit: return 'WriteFailed'
        row=self.rows[key]
        if changes.get('default'):
            for r in self.rows.values(): r['default']=False
        new=changes.get('category')
        if new and new!=row['category'] and self.issue['reference']==key and self.issue['review'] is not None:
            if new=='done': self.issue['review']='done'
            elif new=='cancelled': self.issue['review']=None
        row.update(changes)
        return 'Ok'

    def delete(self,key):
        if key not in self.rows: return 'Absent'
        if self.family=='Status' and self.rows[key]['default']: return 'ProtectedDefault'
        if self.issue['reference']==key: return 'InUse'
        del self.rows[key]
        return 'Ok'

    def apply(self,action):
        name=action['name'];params=action['params'];key='custom';result='Ok'
        if name=='fixture': self.__init__(params['family']);result='Init'
        elif name=='create': result=self.create(key,params['makeDefault'],params['insertOK'])
        elif name=='promote': result=self.update(key,{'default':params['on']},params['writeOK'])
        elif name=='reclass': result=self.update(key,{'category':{'Open':'in_progress','Done':'done','Cancelled':'cancelled'}[params['to']]},params['writeOK'])
        elif name=='assign': self.issue['reference']=key if params['on'] else 'seed'
        elif name=='mark': self.issue['review']='fixing'
        elif name=='remove': result=self.delete(key)
        elif name=='clearAppearance':
            if key in self.rows: self.rows[key].pop('color',None)
            else: result='Absent'
        else: raise ValueError(action)
        return self.observe(result)

    def observe(self,result):
        row=self.rows.get('custom');present=row is not None
        return {'kind':self.family,'seedDefault':self.rows['seed']['default'],
                'row':('DefaultRow' if row['default'] else 'Ordinary') if present else 'Missing',
                'bucket':{'in_progress':'Open','done':'Done','cancelled':'Cancelled'}[row['category']] if present else 'Open',
                'attached':self.issue['reference']=='custom','review':{None:'Unset','fixing':'Fixing','done':'Finished'}[self.issue['review']],
                'decorated':present and 'color' in row,'result':result}


def compact(obj):return json.dumps(obj,sort_keys=True,separators=(',',':'))


def check(graph):
    states={compact(s['state']):s['id'] for s in graph['states']}
    outgoing=defaultdict(list)
    for edge in graph['vectors']:
        if edge['outcome']['kind']=='ok': outgoing[edge['state']].append(edge)
    fresh=Catalog();initial=states[compact(fresh.observe('Init'))];q=deque([(initial,fresh)]);seen={initial};count=0
    while q:
        identity,db=q.popleft()
        for edge in outgoing[identity]:
            nxt=deepcopy(db);observed=nxt.apply(edge['action']);expected=edge['outcome']['state']
            if observed!=expected: raise ValueError(f'{identity} {edge["action"]}: expected {expected}, got {observed}')
            ident=states[compact(expected)];count+=1
            if ident not in seen: q.append((ident,nxt));seen.add(ident)
    if seen!=set(states.values()):raise ValueError('Disconnected model vectors')
    print(f'{count} enabled taxonomy transitions matched concrete reference records over {len(seen)} projected states')


if __name__=='__main__':check(json.load(sys.stdin))
