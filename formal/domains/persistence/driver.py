"""Offline storage adapter. Never issue a write to the source DB. Only modify a new temporary restoration."""
import argparse
from contextlib import closing
import hashlib
import itertools
import json
from pathlib import Path
import sqlite3
import sys
import tempfile

from schema import describe, fresh, key, quote, stopped_host


def rows_digest(db, tables, selected=None):
    # Keep opaque row digests in memory only. Do not publish data, credential material or digests.
    found={}
    for table in tables:
        name=table['table']
        for row in db.execute(f'SELECT rowid,* FROM {quote(name)} ORDER BY rowid'):
            identity=(name,row[0])
            if selected is None or identity in selected:
                found[identity]=hashlib.sha256(repr(row).encode()).digest()
    return found

class Fixture:
    def __init__(self,db,schema):
        self.db=db;self.schema=schema;self.seq=itertools.count(1)
    def insert(self,table,override):
        model=self.schema[table];n=next(self.seq);name=f'contract-fixture-{n}'
        foreign={r['columns'][0]:r for r in model['foreignKeys']}
        tagged={('issue_links','type'):'blocks',('task_statuses','category'):'todo',('custom_field_definitions','type'):'text',('group_project_grants','role'):'viewer',('attachments','kind'):'file',('attachments','entity_type'):'issue'}
        values=dict(override)
        for col in model['columns']:
            field=col['name']
            if field in values or col['hidden']:continue
            if (table,field) in tagged: values[field]=tagged[table,field]; continue
            if not col['notNull'] and not col['primaryKeyOrder']:continue
            if field in foreign:
                target=foreign[field];identifier,_=self.insert(target['table'],{});values[field]=identifier
            elif field=='id':values[field]=name
            elif 'defaultSql' in col:continue
            else:values[field]=n if 'INT' in col['type'].upper() else name+'-'+field
        fields=','.join(map(quote,values));params=','.join('?' for _ in values)
        rowid=self.db.execute(f'INSERT INTO {quote(table)} ({fields}) VALUES ({params})',tuple(values.values())).lastrowid
        return values.get('id'),rowid


def observe(db,edge,parent_id,rowid):
    p=db.execute(f'SELECT 1 FROM {quote(edge["parent"])} WHERE {quote(edge["key"])}=?',(parent_id,)).fetchone()
    child=db.execute(f'SELECT {quote(edge["column"])} FROM {quote(edge["child"])} WHERE rowid=?',(rowid,)).fetchone()
    ref='absent-row' if child is None else 'sql-null' if child[0] is None else 'original' if child[0]==parent_id else 'changed'
    return {'parent':p is not None,'child':child is not None,'reference':ref}


def run(source,schema,case,file,original):
    edge,ending=case['edge'],case['ending']
    if ending not in ('Commit','Rollback','Reopen'):raise ValueError('Unknown schedule')
    # Only the candidate's local fixture knows how to create disposable rows. It does not read the expected outcome.
    for name,column in [(edge['child'],edge['column']),(edge['parent'],edge['key'])]:
        if column not in [c['name'] for c in schema[name]['columns']]:raise ValueError('Unknown field')
    db=sqlite3.connect(file);reader=sqlite3.connect(file)
    try:
        source.backup(db);db.execute('PRAGMA foreign_keys=ON')
        setup=Fixture(db,schema)
        parent,_=setup.insert(edge['parent'],{})
        _,child=setup.insert(edge['child'],{edge['column']:parent})
        db.commit()
        if db.execute('PRAGMA foreign_key_check').fetchall():raise ValueError('Invalid starting fixture')
        checks=[]
        def record(outcome):checks.append(dict(outcome=outcome,visible=observe(db,edge,parent,child),durable=observe(reader,edge,parent,child)))
        record('Seeded');db.execute('BEGIN')
        try:db.execute(f'DELETE FROM {quote(edge["parent"])} WHERE {quote(edge["key"])}=?',(parent,)); outcome='Deleted'
        except sqlite3.IntegrityError as exc:
            if getattr(exc,'sqlite_errorname',None)!='SQLITE_CONSTRAINT_FOREIGNKEY' and exc.args!=('FOREIGN KEY constraint failed',):raise
            outcome='Constraint'
        record(outcome)
        if ending=='Commit':db.commit();record('Committed')
        if ending=='Rollback':db.rollback();record('RolledBack')
        db.close();db=sqlite3.connect(file);db.execute('PRAGMA foreign_keys=ON');record('Reopened')
        if db.execute('PRAGMA foreign_key_check').fetchall():raise ValueError('Broken foreign key after reopening')
        if rows_digest(db,schema.values(),original)!=original:raise ValueError('An unrelated originally restored row changed')
        return checks
    finally:reader.close();db.close()

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--stopped-host',type=Path);args=p.parse_args()
    with closing(stopped_host(args.stopped_host) if args.stopped_host else fresh()) as source:
        tables=list(describe(source));model={r['table']:r for r in tables}
        before=rows_digest(source,tables)
        with tempfile.TemporaryDirectory(dir='tmp/formal',prefix='relation-copy.') as tmp:
            for line in sys.stdin:
                case=json.loads(line)
                with tempfile.TemporaryDirectory(dir=tmp) as restored:
                    try:result=run(source,model,case,Path(restored)/'copy.sqlite',before)
                    except Exception as exc:raise RuntimeError(f'Fixture or storage fault in {case}') from exc
                print(key({'case':case,'observations':result}),flush=True)
        if rows_digest(source,tables)!=before:raise RuntimeError('The original fixture changed')

if __name__=='__main__':main()
