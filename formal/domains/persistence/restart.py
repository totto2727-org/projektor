"""Populate or observe the owned loopback host. Restore only the closed D1 fixture, never KV or a production ledger."""
import argparse
from contextlib import closing
from http.client import HTTPConnection
import json
from pathlib import Path
import sqlite3
import sys
from urllib.parse import quote
from uuid import uuid4
from schema import stopped_host


def http(method,path,body=None,expected=200):
    with closing(HTTPConnection('127.0.0.1',4392,timeout=8)) as client:
        client.request(method,path,json.dumps(body) if body is not None else None,{'x-workspace-slug':'projektor','content-type':'application/json'})
        response=client.getresponse();payload=json.loads(response.read())
        if response.status!=expected:raise ValueError(f'{method} {path}: unexpected {response.status}')
        return payload


def seed():
    tag=uuid4().hex[:6];project=http('POST','/api/projects',{'name':'Restart '+tag,'key':'R'+tag.upper()},201)
    a,b=[http('POST','/api/issues',{'title':'Restart '+tag+suffix,'projectId':project['id']},201) for suffix in ('A','B')]
    http('POST','/api/issues/'+a['id']+'/links',{'targetIssueId':b['id'],'type':'blocks'},201)
    page=http('POST','/api/wiki',{'title':'Restart '+tag,'slug':'restart-'+tag,'content':'Durable content '+tag,'projectId':project['id']},201)
    return {'project':project['id'],'a':a['id'],'b':b['id'],'page':page['id'],'slug':page['slug'],'tag':tag}


def snapshot(ids):
    def get(path,fields):return {k:v for k,v in http('GET',path).items() if k in fields}
    tag=ids['tag'];project=ids['project'];a,b=ids['a'],ids['b']
    p=get('/api/projects/'+project,('id','name','key','workspace_id','created_at'))
    i,j=[get('/api/issues/'+identifier,('id','title','number','project_id','workspace_id','links','created_at')) for identifier in (a,b)]
    page=get('/api/wiki/'+quote(ids['slug'])+'?projectId='+quote(project),('id','title','content','slug','project_id','created_at'))
    if p['name']!='Restart '+tag or p['key']!='R'+tag.upper() or p['id']!=project:raise ValueError('Wrong project after read')
    for entity,identifier,suffix,other,direction in [(i,a,'A',b,'blocks'),(j,b,'B',a,'blocked_by')]:
        if (entity['id'],entity['title'],entity['project_id'])!=(identifier,'Restart '+tag+suffix,project):raise ValueError('Wrong issue after read')
        link,=entity['links']
        if (link['linkedIssueId'],link['type'])!=(other,direction):raise ValueError('Wrong directed relation after read')
    if i['links'][0]['id']!=j['links'][0]['id'] or i['number']==j['number']:raise ValueError('Unstable relation or project-local issue number')
    if (page['id'],page['content'],page['project_id'])!=(ids['page'],'Durable content '+tag,project):raise ValueError('Wrong wiki after read')
    return {'project':p,'issues':[i,j],'page':page}


def restore(directory):
    # Validate the actual source belongs to the acceptance runner before locating any files.
    with closing(stopped_host(directory)) as source:
        if source.execute('PRAGMA integrity_check').fetchall()!=[('ok',)] or source.execute('PRAGMA foreign_key_check').fetchall():raise ValueError('Source integrity check failed')
    source=directory/'storage';destination=directory/'d1-only-restart';destination.mkdir(mode=0o700,exist_ok=False)
    for path in sorted((source/'d1').rglob('*.sqlite')):
        if not path.resolve().is_relative_to(source.resolve()):raise ValueError('Unexpected external source')
        target=destination/path.relative_to(source);target.parent.mkdir(parents=True,exist_ok=True)
        with closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True)) as original, closing(sqlite3.connect(target)) as copy:
            original.backup(copy)
            if copy.execute('PRAGMA integrity_check').fetchall()!=[('ok',)]:raise ValueError('Restored copy failed integrity check')
    return destination

def compare_ledgers(directory):
    with closing(stopped_host(directory)) as original:
        rows = original.execute('SELECT name,hash FROM __projektor_fixture_migrations ORDER BY name').fetchall()
    restored_root = (directory / 'd1-only-restart' / 'd1').resolve(strict=True)
    if not restored_root.is_relative_to(directory.resolve(strict=True)):
        raise ValueError('Restored D1 directory is not owned by this test')
    file, = [p for p in restored_root.rglob('*.sqlite') if p.name != 'metadata.sqlite']
    if not file.resolve().is_relative_to(restored_root):
        raise ValueError('Restored D1 file is not owned by this test')
    with closing(sqlite3.connect(file.resolve().as_uri() + '?mode=ro', uri=True)) as restored:
        observed = restored.execute('SELECT name,hash FROM __projektor_fixture_migrations ORDER BY name').fetchall()
        if observed != rows or restored.execute('PRAGMA foreign_key_check').fetchall():
            raise ValueError('The fixture ledger or restored FK integrity changed on reboot')
    print(f'{len(rows)} acceptance-only ledger records preserved across restart')


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['seed', 'observe', 'restore', 'compare-ledgers'])
    parser.add_argument('--fixture-directory', type=Path, required=True)
    args = parser.parse_args()
    directory = args.fixture_directory.resolve(strict=True)
    if (directory.parent != Path('tmp/formal').resolve() or not directory.name.startswith('three-workers.')
            or not (directory / 'host.log').is_file()):
        raise ValueError('Only the locally owned acceptance fixture may be used')
    if args.command == 'restore':
        print(restore(directory).resolve())
    elif args.command == 'compare-ledgers':
        compare_ledgers(directory)
    elif args.command == 'seed':
        print(json.dumps(seed(), sort_keys=True))
    else:
        print(json.dumps(snapshot(json.load(sys.stdin)), sort_keys=True))
