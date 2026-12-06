"""Portable relational descriptors. Derive only from fresh history or an expressly disposable, stopped test host."""
import argparse
from collections import defaultdict
import json
from pathlib import Path
import sqlite3


def key(value): return json.dumps(value,sort_keys=True,ensure_ascii=False,separators=(',',':'))


def quote(value): return '"' + value.replace('"','""') + '"'


def fresh():
    db=sqlite3.connect(':memory:')
    db.execute('PRAGMA foreign_keys=ON')
    for migration in sorted(Path('migrations').glob('*.sql')):
        db.executescript(migration.read_text())
    return db


def stopped_host(directory):
    # Never accept a DB file, a production DB identifier, an arbitrary directory or a live remote endpoint.
    root=Path('tmp/formal').resolve()
    directory=directory.resolve(strict=True)
    if directory.parent!=root or not directory.name.startswith('three-workers.') or not (directory/'host.log').is_file():
        raise ValueError('Expected a disposable three-worker run directory below tmp/formal')
    candidates=[p for p in (directory/'storage/d1').rglob('*.sqlite') if p.name!='metadata.sqlite']
    source,=candidates
    if not source.resolve().is_relative_to(directory): raise ValueError('DB outside disposable host')
    db=sqlite3.connect(source.resolve().as_uri()+'?mode=ro',uri=True)
    if not db.execute("SELECT 1 FROM sqlite_schema WHERE name='__projektor_fixture_migrations'").fetchone():
        db.close(); raise ValueError('Not an acceptance fixture database')
    return db


def describe(db):
    # Do not publish provider internals, FTS shadow pages, or the acceptance-only ledger as application data.
    tables=[(name,kind,without,strict) for schema,name,kind,_,without,strict in db.execute('PRAGMA table_list')
            if schema=='main' and kind in ('table','virtual') and not name.startswith(('sqlite_','_cf_','__projektor_fixture_'))]
    sql=dict(db.execute("SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL"))
    for table,kind,without,strict in sorted(tables):
        columns=[dict(name=name,type=typ,notNull=bool(nn),primaryKeyOrder=pk,hidden=hidden,**({'defaultSql':default} if default is not None else {}))
                 for _,name,typ,nn,default,pk,hidden in db.execute(f'PRAGMA table_xinfo({quote(table)})')]
        grouped=defaultdict(list)
        for number,seq,parent,child_col,parent_col,update,delete,match in db.execute(f'PRAGMA foreign_key_list({quote(table)})'):
            grouped[number].append((seq,parent,child_col,parent_col,update,delete,match))
        foreign=[]
        for group in grouped.values():
            group=sorted(group);_,parent,_,_,update,delete,match=group[0]
            foreign.append(dict(columns=[r[2] for r in group],table=parent,references=[r[3] for r in group],onUpdate=update,onDelete=delete,match=match))
        indexes=[]
        for _,index,unique,origin,partial in db.execute(f'PRAGMA index_list({quote(table)})'):
            terms=[dict(column=name,descending=bool(desc),collation=coll,position=seq) for seq,cid,name,desc,coll,used in db.execute(f'PRAGMA index_xinfo({quote(index)})') if used]
            indexes.append(dict(name=index,unique=bool(unique),origin=origin,partial=bool(partial),terms=terms,**({'sql':sql[index]} if index in sql else {})))
        yield dict(table=table,kind=kind,withoutRowid=bool(without),strict=bool(strict),columns=columns,
                   foreignKeys=sorted(foreign,key=key),indexes=sorted(indexes,key=lambda r:r['name']),sql=sql[table])


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--stopped-host',type=Path);args=parser.parse_args()
    db=stopped_host(args.stopped_host) if args.stopped_host else fresh()
    try:
        for row in describe(db): print(key(row))
    finally: db.close()
