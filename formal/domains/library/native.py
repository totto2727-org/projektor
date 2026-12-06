"""Normalize validated native result envelopes; reject unknown keys or repeated occurrence IDs."""
import json
import re
import sys


seen = set()
for line in sys.stdin:
    row = json.loads(line)
    if set(row) == {'_tag','success'} and row['_tag'] == 'Success':
        observed = {'status': 200, 'body': row['success']}
    elif set(row) == {'_tag','failure'} and row['_tag'] == 'Failure':
        body = row['failure']; occurrence = body.pop('occurrenceId')
        if not re.fullmatch(r'urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}', occurrence) or occurrence in seen:
            raise ValueError('Missing or reused occurrence identifier')
        seen.add(occurrence)
        observed = {'status': body.pop('status'), 'body': body}
    else:
        raise ValueError('Unexpected Result envelope')
    print(json.dumps(observed))
