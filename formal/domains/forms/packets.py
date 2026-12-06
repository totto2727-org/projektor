"""Expand FormAdmission initial FSL classes into portable admission packets and compare observations."""
import argparse
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
PACKETS = HERE / 'packets.ndjson'


def packets(artifact):
    if artifact['spec'] != 'FormAdmission' or artifact['result'] != 'conformance':
        raise ValueError('Expected FormAdmission conformance output')
    (initial,) = [s['id'] for s in artifact['states'] if s['depth'] == 0]
    rows = []
    for vector in artifact['vectors']:
        if vector['state'] != initial:
            continue
        outcome = vector['outcome']
        assert outcome['kind'] == 'ok'
        rows.append({
            'case': vector['action']['params'],
            'expect': outcome['state']['result'],
        })
    rows.sort(key=lambda r: (r['case']['route'], r['case']['input'], r['case']['sameOrigin']))
    return rows


def compare(stream):
    expected = [json.loads(line) for line in PACKETS.read_text().splitlines() if line.strip()]
    observed = [json.loads(line) for line in stream.read().splitlines() if line.strip()]
    if len(observed) != len(expected):
        raise ValueError(f'Form admission mismatch: expected {len(expected)} observations, got {len(observed)}')
    by_case = {json.dumps(row['case'], sort_keys=True): row for row in observed}
    for exp in expected:
        key = json.dumps(exp['case'], sort_keys=True)
        if key not in by_case:
            raise ValueError(f'Form admission mismatch: missing case {key}')
        actual = by_case[key]['observed']
        if actual != exp['expect']:
            raise ValueError(
                f"Form admission mismatch for {key}: expected {exp['expect']}, observed {actual}"
            )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', nargs='?', default='generate', choices=('generate', 'compare'))
    args = parser.parse_args()
    if args.mode == 'generate':
        for row in packets(json.load(sys.stdin)):
            print(json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(',', ':')))
    else:
        compare(sys.stdin)


if __name__ == '__main__':
    main()
