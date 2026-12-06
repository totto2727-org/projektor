"""Check that the model invariant and observed native replay can both fail."""
import json
import os
from pathlib import Path
import subprocess
import sys


def main(directory):
    reference = Path('formal/system.fsl').read_text()
    protected = 'objectPresent = objectPresent and caller != Home'
    if reference.count(protected) != 1:
        sys.exit('Mutation target changed. Review the negative control.')
    specimen = directory / 'negative-control.fsl'
    specimen.write_text(reference.replace(protected, 'objectPresent = false'))
    verify = subprocess.run([os.environ['FSL'], 'verify', '--engine', 'explicit', '--no-cache', str(specimen)], capture_output=True, text=True, check=False)
    evidence = json.loads(verify.stdout)
    (directory / 'negative-model.json').write_text(verify.stdout)
    if verify.returncode == 0 or evidence.get('result') != 'violated' or evidence['requirement']['id'] != 'INV-SYS-003':
        sys.exit('Removing attachment ownership check did not violate the expected model transition')
    rows = [json.loads(line) for line in Path('formal/traces.ndjson').read_text().splitlines()]
    target, = [r for r in rows if r['action'] == {'name': 'removeObject', 'params': {'caller': 'Away'}}]
    target['expect']['outcome'] = 'Removed'
    alternate = directory / 'negative-traces.ndjson'
    alternate.write_text(''.join(json.dumps(r) + '\n' for r in rows))
    with (directory / 'observed.ndjson').open() as observations:
        check = subprocess.run([sys.executable, 'formal/replay.py', 'compare', '--vectors', str(alternate)], stdin=observations, capture_output=True, text=True, check=False)
    (directory / 'negative-replay.txt').write_text(check.stderr)
    if check.returncode == 0 or '"outcome":"Missing"' not in check.stderr or '"outcome":"Removed"' not in check.stderr:
        sys.exit('Incorrect cross-workspace deletion result did not fail against actual Worker observations')


if __name__ == '__main__':
    main(Path(sys.argv[1]))
