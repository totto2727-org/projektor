"""Independent interpretation of Projektor's MCP pre-handler contract over JSON values.

This is not a general-purpose JSON Schema validator. Accepting input does not
mean a domain command accepts it, converts it, authorizes it, or executes it.
"""
import json
import math
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[2]
JS_SPACE = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'


def json_type(value):
    return {type(None):'null',bool:'boolean',int:'number',float:'number',str:'string',list:'array',dict:'object'}[type(value)]


def numeric(value):
    if type(value) in (int,float):
        return float(value)
    if type(value)==str:
        text=value.strip(JS_SPACE)
        if re.fullmatch(r'-?[0-9]+(?:\.[0-9]+)?',text):return float(text)
    return None


def matches(value,kind):
    if kind=='boolean':return type(value)==bool or (type(value)==str and value in ('true','false','1','0',''))
    n=numeric(value)
    if kind=='number':return n is not None and (type(value)==str or math.isfinite(n))
    if kind=='integer':return n is not None and math.isfinite(n) and n.is_integer()
    if kind in ('string','object','array','null'):return json_type(value)==kind
    return True


def js_equal(a,b):
    # Schema enum literals and request values arrive from different JSON documents.
    return json_type(a) not in ('object','array') and json_type(a)==json_type(b) and a==b


def compact(x):return json.dumps(x,ensure_ascii=False,separators=(',',':'))


def field_order(tool,node,props,order):
    if len(props)<2:return list(props)
    names=order[tool][node]
    if set(names)!=set(props) or len(names)!=len(props):raise ValueError(f'Incomplete declared property order: {tool}/{node}')
    return names


def problems(tool,schema,args,order):
    result=[]
    def fail(path,msg):result.append({'path':path,'message':msg})
    def obj(tree,values,path,node):
        required=tree.get('required',[]);props=tree.get('properties',{});prefix=path+'.' if path else ''
        for key in required:
            if key not in values:fail(prefix+key,'is required')
        for key in field_order(tool,node,props,order):
            if key in values and not (values[key] is None and key not in required):
                visit(props[key],values[key],prefix+key,node+'/'+key)
    def visit(tree,v,path,node):
        if v is None and tree.get('nullable') is True:return
        types=tree.get('type',[]);types=[types] if isinstance(types,str) else types
        if types and not any(matches(v,t) for t in types):
            fail(path,'must be '+' or '.join(types)+', got '+json_type(v));return
        if 'enum' in tree and not any(js_equal(v,e) for e in tree['enum']):
            fail(path,'must be one of '+', '.join(map(compact,tree['enum'])));return
        if isinstance(v,list):
            if 'minItems' in tree and len(v)<tree['minItems']:fail(path,f"must have at least {tree['minItems']} items")
            if 'maxItems' in tree and len(v)>tree['maxItems']:fail(path,f"must have at most {tree['maxItems']} items")
            if isinstance(tree.get('items'),dict):
                for i,elem in enumerate(v):visit(tree['items'],elem,f'{path}[{i}]',node+'/*')
        if isinstance(v,str):
            length=len(v.encode('utf-16-le','surrogatepass'))//2
            if 'minLength' in tree and length<tree['minLength']:fail(path,f"must be at least {tree['minLength']} characters")
            if 'maxLength' in tree and length>tree['maxLength']:fail(path,f"must be at most {tree['maxLength']} characters")
        n=numeric(v)
        if n is not None:
            if 'minimum' in tree and n<tree['minimum']:fail(path,f"must be >= {tree['minimum']}")
            if 'maximum' in tree and n>tree['maximum']:fail(path,f"must be <= {tree['maximum']}")
        if isinstance(v,dict):obj(tree,v,path,node)
    obj(schema,args,'','');return result


def catalog():
    schemas={r['id']:r['value']['inputSchema'] for line in (ROOT/'interfaces.ndjson').read_text().splitlines() if (r:=json.loads(line))['family']=='mcp'}
    return schemas,{r['name']:r['order'] for r in map(json.loads,Path(__file__).with_name('property-order.ndjson').read_text().splitlines())}


def observe(row,schemas,order):
    tool=row['name'];read=tool.startswith(('list_','get_','search_')) or tool=='wiki_tree';scopes=row.get('scopes')
    if scopes is not None and not any(x in scopes for x in (['read','write','*'] if read else ['write','*'])):return {'decision':'Insufficient'}
    if tool not in schemas:return {'decision':'UnknownTool'}
    issues=problems(tool,schemas[tool],row['arguments'],order)
    return {'decision':'Validation','issues':issues} if issues else {'decision':'ToHandler'}


def tool_error(issues):
    fields={}
    for issue in issues:fields.setdefault(issue['path'],[]).append(issue['message'])
    missing=[x['path'] for x in issues if x['message']=='is required']
    return {'code':'validation','fields':fields,'message':'Missing required argument(s): '+', '.join(missing) if len(missing)==len(issues) else 'Invalid arguments','hint':'Fix '+', '.join(fields)+' and retry.'}


if __name__=='__main__':
    schemas,order=catalog()
    for line in sys.stdin:print(compact(observe(json.loads(line),schemas,order)))
