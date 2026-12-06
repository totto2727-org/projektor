"""Replay public session HTTP on a loopback Workerd or a local independent port."""
import argparse
from http.client import HTTPConnection
from ipaddress import ip_address
import json
from pathlib import Path
from urllib.parse import urlencode, urlsplit


def verify(origin, lines):
    dest = urlsplit(origin)
    if dest.scheme != 'http' or not ip_address(dest.hostname).is_loopback or dest.netloc != dest.hostname + ':' + str(dest.port) or dest.path or dest.query or dest.fragment:
        raise ValueError('Use an explicit http://127.0.0.1:PORT loopback target')
    count = 0
    with_connection = HTTPConnection(dest.hostname, dest.port, timeout=5)
    try:
        for line in lines:
            row = json.loads(line)
            req, want = row['request'], row['expect']
            h = {k: origin if v == '$ORIGIN' else v for k,v in req['headers'].items()}
            fields = {k: v if isinstance(v, str) else v['repeat'] * v['count'] for k,v in req['form'].items()}
            with_connection.request(req['method'], req['path'], headers=h, body=urlencode(fields) if fields else None)
            res = with_connection.getresponse()
            body = res.read()
            actual = {'status': res.status}
            for header in ('allow','location'):
                if res.getheader(header) is not None:
                    actual[header] = res.getheader(header)
            if 'error' in want:
                actual['error'] = json.loads(body)['error']
            if res.status == 303 and res.getheader('cache-control') != 'private, no-store':
                raise ValueError(f'{row["case"]}: redirect not private')
            if actual != want:
                raise ValueError(f'{row["case"]}: expected {want}, observed {actual}')
            count += 1
    finally:
        with_connection.close()
    if count != 270:
        raise ValueError(f'Expected 270 distinct input combinations, received {count}')
    print(f'{count} HTTP requests matched the model on {origin}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('origin')
    parser.add_argument('--packets', type=Path, default=Path(__file__).with_name('packets.ndjson'))
    args = parser.parse_args()
    with args.packets.open() as stream:
        verify(args.origin,stream)
