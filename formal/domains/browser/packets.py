"""Expand all enabled initial FSL input classes to portable HTTP request templates."""
import json
import sys
from urllib.parse import urlencode


PATH = '/issues?workspace=beta&projectId=p#active'
LOCATION = '/auth/login?' + urlencode({'redirect_url': PATH})
RESULT = {
    'MethodDenied': {'status': 405, 'allow': 'POST'},
    'OriginDenied': {'status': 403, 'error': 'A same-origin mutation request is required.'},
    'LoginScoped': {'status': 303, 'location': LOCATION},
    'LoginRoot': {'status': 303, 'location': '/auth/login?redirect_url=%2F'},
    'LogoutAccess': {'status': 303, 'location': '/cdn-cgi/access/logout'},
    'InvalidForm': {'status': 400},
}
FIELDS = {'Login': {'action': 'login', 'redirect_url': PATH}, 'LoginDefault': {'action': 'login'},
          'ExternalLogin': {'action': 'login', 'redirect_url': 'https://other.invalid/'},
          'Logout': {'action': 'logout', 'redirect_url': 'https://other.invalid/'}, 'Invalid': {'action': 'unknown'}}


def packets(artifact):
    if artifact['spec'] != 'SessionNavigation' or artifact['result'] != 'conformance':
        raise ValueError('Expected SessionNavigation conformance output')
    initial, = [s['id'] for s in artifact['states'] if s['depth'] == 0]
    for v in artifact['vectors']:
        if v['state'] != initial:
            continue
        p = v['action']['params']
        method = {'Get': 'GET', 'Post': 'POST', 'Other': 'PUT'}[p['method']]
        headers = {'content-type': 'text/plain' if p['body'] == 'WrongMedia' else 'application/x-www-form-urlencoded'}
        if p['origin'] != 'Omitted':
            headers['origin'] = '$ORIGIN' if p['origin'] == 'Same' else 'https://other.invalid'
        if p['crossSite']:
            headers['sec-fetch-site'] = 'cross-site'
        form = dict(FIELDS[p['intent']])
        if p['body'] == 'Oversize':
            # The wire template uses one compact repeat instruction rather than 8 KiB per row.
            form['padding'] = {'repeat': 'x', 'count': 8193}
        outcome = v['outcome']
        assert outcome['kind'] == 'ok'
        yield {'case': p, 'request': {'method': method, 'path': '/auth/session', 'headers': headers,
               'form': {} if method == 'GET' else form}, 'expect': RESULT[outcome['state']['result']]}


if __name__ == '__main__':
    for row in packets(json.load(sys.stdin)):
        print(json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(',', ':')))
