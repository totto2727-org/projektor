"""Input-only adapter for the real REST and MCP ports. Requires a fresh, explicitly selected local fixture."""
import argparse
import json
from pathlib import Path
import sys
from urllib.parse import quote, urlencode

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'identity'))
from discover import Discovery


def observe(client, row):
    if row['principal'] != 'reader':
        raise ValueError('This adapter does not exercise global auth gateway failures')
    op = row['operation']
    if row['port'] == 'mcp':
        params = {'name':{'index':'list_playbooks','book':'get_playbook','workflow':'get_workflow'}[op]}
        if 'input' in row:
            params['arguments'] = row['input']
        result = client.rpc('tools/call',params)['result']
        text, = result['content']
        if set(text) != {'type','text'} or text['type'] != 'text' or result['resultType'] != 'complete':
            raise ValueError('Unexpected MCP content envelope')
        return {'status':200,'body':{'isError':result.get('isError',False),'text':json.loads(text['text'])}}
    if row['port'] != 'rest':
        raise ValueError('Only REST/MCP are HTTP transports')
    if op == 'book':
        path = '/api/playbooks/' + quote(row['input'], safe='')
    elif op == 'index':
        path = '/api/playbooks'
    else:
        query = urlencode([tuple(pair) for pair in row.get('input',[])])
        path = '/api/workflow' + ('?' + query if query else '')
    client.conn.request('GET', path, headers=client.headers)
    response = client.conn.getresponse()
    if response.getheader('Content-Type','').partition(';')[0] != 'application/json':
        raise ValueError('REST did not return JSON')
    return {'status':response.status,'body':json.loads(response.read())}


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__); cli.add_argument('--disposable-origin',required=True); cli.add_argument('--workspace',required=True)
    args = cli.parse_args(); client = Discovery(args.disposable_origin,args.workspace)
    try:
        client.setup()
        del client.headers['x-workspace-slug']  # workspace belongs to MCP transport path only
        for line in sys.stdin:
            print(json.dumps(observe(client,json.loads(line))), flush=True)
    finally:
        client.conn.close()
