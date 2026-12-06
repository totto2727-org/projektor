"""Check the portable persistence interface without changing its expected files."""
import argparse
import json
from contextlib import closing
from pathlib import Path
import subprocess
import sys

from schema import describe,fresh,key,stopped_host

BASE=Path(__file__).parent

def check(log, stopped=None):
    log=log.resolve(strict=True)
    with closing(stopped_host(stopped) if stopped else fresh()) as db:
        obtained=''.join(key(row)+'\n' for row in describe(db))
        if obtained!=(BASE/'schema.ndjson').read_text():raise ValueError('Relational schema differs from the port IDL')
        if stopped:
            required=('projects','issues','workspace_members','wiki_pages')
            if any(not db.execute('SELECT 1 FROM '+n+' LIMIT 1').fetchone() for n in required):raise ValueError('Restore test needs a populated native fixture')
            names={row[0] for row in db.execute('SELECT name FROM __projektor_fixture_migrations')}
            if names!={p.name for p in Path('migrations').glob('*.sql')}:raise ValueError('Unexpected acceptance fixture history')
    arguments=[sys.executable,str(BASE/'packets.py')]
    wire=subprocess.check_output([*arguments,'requests'])
    driver=[sys.executable,str(BASE/'driver.py')]+(['--stopped-host',str(stopped)] if stopped else [])
    observed=subprocess.check_output(driver,input=wire)
    (log/('restored-observed.ndjson' if stopped else 'fresh-observed.ndjson')).write_bytes(observed)
    subprocess.run([*arguments,'compare'],input=observed,check=True)
    # Reject the same visible state promoted early in another connection, not only a missing case.
    rows=list(map(json.loads,observed.splitlines()))
    altered=next(r for r in rows if r['observations'][1]['visible']!=r['observations'][1]['durable'])
    altered['observations'][1]['durable']=altered['observations'][1]['visible']
    mutant=''.join(key(row)+'\n' for row in rows).encode()
    rejected=subprocess.run([*arguments,'compare'],input=mutant,capture_output=True)
    if rejected.returncode!=1 or not rejected.stderr.startswith(b'Persistence mismatch: '):raise ValueError('Persistence oracle did not reject an uncommitted dirty read')

if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('log',type=Path);p.add_argument('--stopped-host',type=Path);a=p.parse_args();check(a.log,a.stopped_host)
