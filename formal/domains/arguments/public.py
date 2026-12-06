"""Compare the actual MCP wire outcome for a fixed read-only local admission slice. No write tool is called."""
import argparse
import json
from pathlib import Path
import sys
from reference import catalog, observe, tool_error
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'identity'))
from discover import Discovery, PROTOCOL


CASES=[('get_playbook',{}),('get_playbook',{'name':None}),('get_wiki_revision_diff',{}),
       ('get_wiki_revision_diff',{'slug':True}),('get_issue',{'id':7,'fields':['a',True,4],'verbose':'yes','view':'x'}),
       ('get_workflow',{'ifVersion':'😀'*33}),('list_issues',{'bodyChars':'1e2','priority':'z'}),
       ('get_formal_unregistered',{}),('formal_unregistered',{}),('get_workflow',{'ifVersion':'😀'*32})]


def wire(client,name,args):
    params={'name':name,'arguments':args,'_meta':{'io.modelcontextprotocol/protocolVersion':PROTOCOL,'io.modelcontextprotocol/clientCapabilities':{}}}
    h={**client.headers,'MCP-Protocol-Version':PROTOCOL,'Mcp-Name':name,'Mcp-Method':'tools/call','Accept':'application/json, text/event-stream'}
    client.conn.request('POST',client.path,json.dumps({'id':1,'jsonrpc':'2.0','method':'tools/call','params':params}),h)
    resp=client.conn.getresponse();body=json.loads(resp.read())
    if body.get('id')!=1 or body.get('jsonrpc')!='2.0':raise ValueError('Mismatched request correlation')
    return resp.status,resp.getheader('WWW-Authenticate'),body


def check(origin,workspace):
    client=Discovery(origin,workspace);schemas,order=catalog()
    try:
        client.setup()
        for name,args in CASES:
            projected=observe({'name':name,'scopes':['read'],'arguments':args},schemas,order);d=projected['decision']
            status,challenge,body=wire(client,name,args)
            if d=='Insufficient':
                expected='Bearer error="insufficient_scope", resource_metadata="'+origin+'/.well-known/oauth-protected-resource'+client.path+'", scope="projektor:read projektor:write"'
                if status!=403 or challenge!=expected or body['error']['code']!=-32003:raise ValueError(f'Scope check mismatch: {status}, {challenge}, {body}')
            elif status!=200 or challenge is not None:raise ValueError(f'Unexpected authentication response: {status}')
            elif d=='UnknownTool':
                if body['error']['code']!=-32602 or name not in body['error']['message']:raise ValueError('Unknown name was not a protocol error')
            else:
                result=body['result'];part,=result['content'];value=json.loads(part['text'])
                if part['type']!='text' or result['resultType']!='complete':raise ValueError('Unexpected protocol content')
                if d=='Validation':
                    if result.get('isError') is not True or value!={'error':tool_error(projected['issues'])}:raise ValueError(f'Wrong error for {name}: {value} vs {projected}')
                elif result.get('isError',False) or 'version' not in value or value.get('title')!=client.canonical['title']:raise ValueError('Expected immutable read reached its handler')
            print(json.dumps({'name':name,'class':d,'status':status}))
    finally:client.conn.close()


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--disposable-origin',required=True);p.add_argument('--workspace',required=True);a=p.parse_args();check(a.disposable_origin,a.workspace)
