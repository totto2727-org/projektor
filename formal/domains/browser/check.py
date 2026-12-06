"""Own a fresh local acceptance host for the duration of the public HTTP replay."""
from contextlib import ExitStack
from http.client import HTTPConnection, HTTPException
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
    available()
    with (directory / 'host.log').open('w') as log:
        host = subprocess.Popen(['nix','develop','--command','vp','preview','--config',CONFIG+'vite.config.ts','--host','127.0.0.1','--port','4393','--strictPort'], env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
        try:
            deadline = time.monotonic() + 100
            while host.poll() is None and not ready():
                if time.monotonic() >= deadline:
                    raise RuntimeError('Local API fixture did not become ready')
                time.sleep(.25)
            if host.poll() is not None:
                raise RuntimeError(f'Acceptance preview exited {host.returncode}; see {directory}/host.log')
            with Path(__file__).with_name('packets.ndjson').open() as stream:
                verify('http://127.0.0.1:4393', stream)
            checks = [sys.executable,'formal/replay.py']
            for family, driver in [('planning','driver.py'),('identity','discover.py'),('relations','driver.py')]:
                base = Path('formal/domains') / family
                vector = ['--vectors',str(base/'traces.ndjson')]
                wire = subprocess.check_output([*checks,'requests',*vector])
                result = subprocess.check_output([sys.executable,str(base/driver),'--disposable-origin','http://127.0.0.1:4392','--workspace','projektor'],input=wire)
                (directory / f'{family}-observations.ndjson').write_bytes(result)
                subprocess.run([*checks,'compare',*vector],input=result,check=True)
                print(f'{family}: API port replay passed',flush=True)
        finally:
            if host.poll() is None:
                os.killpg(host.pid, signal.SIGTERM)
                host.wait(timeout=20)


if __name__ == '__main__':
    check()
