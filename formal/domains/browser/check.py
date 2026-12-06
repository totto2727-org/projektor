"""Own a fresh local acceptance host for the duration of the public HTTP replay."""
from contextlib import ExitStack, contextmanager
from http.client import HTTPConnection, HTTPException
import errno
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time

from replay import verify


CONFIG = 'tests/e2e-alchemy/'


def ready():
    client = HTTPConnection('127.0.0.1', 4392, timeout=2)
    try:
        client.request('GET', '/auth/me')
        response = client.getresponse()
        response.read()
        return response.status == 200
    except (OSError, HTTPException):
        return False
    finally:
        client.close()


def available():
    with ExitStack() as held:
        for port in (4392, 4393):
            sock = held.enter_context(socket.socket())
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(('127.0.0.1', port))
            sock.listen()


def check():
    root = Path('tmp/formal')
    root.mkdir(parents=True, exist_ok=True)
    directory = Path(tempfile.mkdtemp(prefix='three-workers.', dir=root))
    print(f'Local host evidence: {directory}', flush=True)
    available()  # Never reuse a pre-existing server.
    env = dict(os.environ, PROJEKTOR_E2E_STORAGE_DIRECTORY=str((directory / 'storage').resolve()))
    for name in ('core.vite.config.ts', 'api.vite.config.ts', 'vite.config.ts'):
        with (directory / ('build-' + name + '.log')).open('w') as log:
            subprocess.run(['nix','develop','--command','vp','build','--config',CONFIG+name], stdout=log, stderr=subprocess.STDOUT, check=True, env=env)
    restart = [sys.executable, 'formal/domains/persistence/restart.py', '--fixture-directory', str(directory)]
    broad = dict(env, PROJEKTOR_E2E_STORAGE_DIRECTORY=str((directory/'port-storage').resolve()))
    with preview(directory,broad,'ports-host.log'):
        with Path(__file__).with_name('packets.ndjson').open() as stream:
            verify('http://127.0.0.1:4393', stream)
        checks = [sys.executable,'formal/replay.py']
        for family, driver in [('planning','driver.py'),('identity','discover.py'),('relations','driver.py'),('taxonomy','public.py'),('fields','public.py')]:
            base = Path('formal/domains') / family
            vector = ['--vectors',str(base/'traces.ndjson')]
            wire = subprocess.check_output([*checks,'requests',*vector])
            result = subprocess.check_output([sys.executable,str(base/driver),'--disposable-origin','http://127.0.0.1:4392','--workspace','projektor'],input=wire)
            (directory / f'{family}-observations.ndjson').write_bytes(result)
            subprocess.run([*checks,'compare',*vector],input=result,check=True)
            if family=='taxonomy':
                rows=list(map(json.loads,result.splitlines()))
                done=next(r for r in rows if r['action']['name']=='reclass' and r['action']['params']['to']=='Done')
                done['actual']['review']='Fixing'  # Simulate a port that updates the issue but forgets its attachment.
                altered=b'\n'.join(json.dumps(r).encode() for r in rows)
                negative=subprocess.run([*checks,'compare',*vector],input=altered,capture_output=True)
                (directory/'taxonomy-negative.log').write_bytes(negative.stderr)
                if negative.returncode==0 or b'expected' not in negative.stderr: raise ValueError('Missed cross-domain review regression')
            if family=='fields':
                rows=list(map(json.loads,result.splitlines()))
                empty=next(r for r in rows if r['actual']['stored']=='EmptyText')
                empty['actual']['queries'][0]=False  # Drop an existing zero-length string from equality search.
                altered=b'\n'.join(json.dumps(r).encode() for r in rows)
                negative=subprocess.run([*checks,'compare',*vector],input=altered,capture_output=True)
                (directory/'fields-negative.log').write_bytes(negative.stderr)
                if negative.returncode==0 or b'expected' not in negative.stderr: raise ValueError('Missed absent vs empty stored field')
            print(f'{family}: API port replay passed',flush=True)
        navigation = Path('formal/domains/navigation')
        vector = ['--vectors', str(navigation/'traces.ndjson')]
        wire = subprocess.check_output([*checks, 'requests', *vector])
        observed = subprocess.check_output([sys.executable, str(navigation/'public.py'), '--disposable-web', 'http://127.0.0.1:4393', '--disposable-api', 'http://127.0.0.1:4392', '--workspace', 'projektor'], input=wire)
        (directory/'navigation.ndjson').write_bytes(observed)
        subprocess.run([*checks,'compare',*vector],input=observed,check=True)
        rows = list(map(json.loads, observed.splitlines()))
        stale = next(r for r in rows if r['action']['name']=='savedLink' and r['actual']['issue']=='Revised')
        stale['actual']['issue']='Original'  # Same address, but a cached old record would be stale.
        negative = subprocess.run([*checks,'compare',*vector], input=b'\n'.join(json.dumps(r).encode() for r in rows), capture_output=True)
        (directory/'navigation-negative.log').write_bytes(negative.stderr)
        if negative.returncode==0 or b'expected' not in negative.stderr: raise ValueError('Did not detect stale bookmarked content')
        print(f'{len(rows)} cold navigation observations matched', flush=True)
        library = Path('formal/domains/library')
        for port in ('rest', 'mcp'):
            wire = subprocess.check_output([sys.executable, str(library/'packets.py'), 'requests', '--port', port])
            observed = subprocess.check_output([sys.executable, str(library/'public_adapter.py'), '--disposable-origin', 'http://127.0.0.1:4392', '--workspace', 'projektor'], input=wire)
            (directory/f'library-{port}.ndjson').write_bytes(observed)
            subprocess.run([sys.executable, str(library/'packets.py'), 'compare', '--port', port], input=observed, check=True)
        binary = Path('formal/domains/binary')
        requests = subprocess.check_output([sys.executable,str(binary/'packets.py'),'requests'])
        with (directory/'binary.ndjson').open('wb') as result:
            subprocess.run([sys.executable,str(binary/'driver.py'),'--disposable-api','http://127.0.0.1:4392','--disposable-web','http://127.0.0.1:4393','--workspace','projektor'],input=requests,stdout=result,check=True)
        with (directory/'binary.ndjson').open('rb') as observations:
            subprocess.run([sys.executable,str(binary/'packets.py'),'compare'],stdin=observations,check=True)
        rows=list(map(json.loads,(directory/'binary.ndjson').read_text().splitlines()))
        drained=next(row for row in rows if row['reply'].get('length',0)>257)
        drained['reply']['sha256']='0'*64  # Retain length and headers, corrupt only the full-content commitment.
        altered=b'\n'.join(json.dumps(row).encode() for row in rows)
        negative=subprocess.run([sys.executable,str(binary/'packets.py'),'compare'],input=altered,capture_output=True)
        (directory/'binary-negative.log').write_bytes(negative.stderr)
        if negative.returncode==0 or b'Binary mismatch' not in negative.stderr:
            raise ValueError('Binary oracle did not distinguish corrupted content')
        with (directory/'arguments.ndjson').open('wb') as result:
            subprocess.run([sys.executable,'formal/domains/arguments/public.py','--disposable-origin','http://127.0.0.1:4392','--workspace','projektor'],stdout=result,check=True)
        print('MCP pre-handler wire outcomes matched',flush=True)
    # Keep the population/recovery scenario independent of unrelated suites' rate budgets.
    with preview(directory,env,'host.log'):
        subprocess.run([sys.executable,'formal/domains/composition/host.py',str(directory),'--disposable-origin','http://127.0.0.1:4392','--workspace','projektor'],check=True)
        realtime = Path('formal/domains/realtime')
        selected = ['--vectors',str(realtime/'traces.ndjson'),'--scenario','without-a-hub']
        wire = subprocess.check_output([*checks,'requests',*selected])
        observed = subprocess.check_output([sys.executable,str(realtime/'public.py'),'--disposable-origin','http://127.0.0.1:4392','--workspace','projektor'], input=wire)
        (directory/'realtime-disabled.ndjson').write_bytes(observed)
        subprocess.run([*checks,'compare',*selected],input=observed,check=True)
        print('Unbound realtime public port replay passed',flush=True)
        forms = Path('formal/domains/forms')
        observed_forms = subprocess.check_output([sys.executable, str(forms/'public.py'), '--disposable-web', 'http://127.0.0.1:4393', '--disposable-api', 'http://127.0.0.1:4392', '--workspace', 'projektor'])
        (directory/'forms-admission.ndjson').write_bytes(observed_forms)
        subprocess.run([sys.executable, str(forms/'packets.py'), 'compare'], input=observed_forms, check=True)
        form_rows = list(map(json.loads, observed_forms.splitlines()))
        precedence = next(r for r in form_rows if r['case'] == {'input': 'WrongMedia', 'route': 'Automatic', 'sameOrigin': False})
        precedence['observed'] = 'Origin'
        neg_forms = subprocess.run([sys.executable, str(forms/'packets.py'), 'compare'], input=b'\n'.join(json.dumps(r).encode() for r in form_rows), capture_output=True)
        (directory/'forms-negative.log').write_bytes(neg_forms.stderr)
        if neg_forms.returncode == 0 or b'Form admission mismatch' not in neg_forms.stderr:
            raise ValueError('Form admission oracle did not detect automatic decode precedence regression')
        print(f'{len(form_rows)} form admission observations and 6 cold SSR forms matched', flush=True)

        identifiers=subprocess.check_output([*restart,'seed'])
        before=subprocess.check_output([*restart,'observe'],input=identifiers)
    # The original process has exited. Only read that fixture and perform writes in a fresh copy.
    subprocess.run([sys.executable,'formal/domains/persistence/check.py',str(directory),'--stopped-host',str(directory)],check=True)
    restored = subprocess.check_output([*restart, 'restore'], text=True).strip()
    with preview(directory,dict(env,PROJEKTOR_E2E_STORAGE_DIRECTORY=restored),'restart-host.log'):
        after=subprocess.check_output([*restart,'observe'],input=identifiers)
    if after != before:
        raise ValueError('Cold D1-only restart changed public project, issue, relation or wiki fields')
    subprocess.run([*restart, 'compare-ledgers'], check=True)
    print('Cold three-Worker restart preserved project, issue numbers, directed relation and wiki identity/content',flush=True)



@contextmanager
def preview(directory,env,filename):
    available()
    with (directory / filename).open('w') as log:
        host = subprocess.Popen(['nix','develop','--command','vp','preview','--config',CONFIG+'vite.config.ts','--host','127.0.0.1','--port','4393','--strictPort'], env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            deadline = time.monotonic() + 100
            while host.poll() is None and not ready():
                if time.monotonic() >= deadline:
                    raise RuntimeError('Local API fixture did not become ready')
                time.sleep(.25)
            if host.poll() is not None:
                raise RuntimeError(f'Acceptance preview exited {host.returncode}; see {directory}/{filename}')
            yield
        finally:
            if host.poll() is None:
                os.killpg(host.pid, signal.SIGTERM)
                host.wait(timeout=20)
            # The launcher can exit before its workerd child releases the listen sockets.
            # Wait only for availability, never attach to or terminate another server.
            deadline = time.monotonic() + 20
            while True:
                try:
                    available()
                    break
                except OSError as error:
                    if error.errno != errno.EADDRINUSE or time.monotonic() >= deadline:
                        raise
                    time.sleep(.1)


if __name__ == '__main__':
    check()
