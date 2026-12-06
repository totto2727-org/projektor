"""JSON Lines boundary for alternate implementations. Uses no project code."""
import argparse
import itertools
import json
import sys
from pathlib import Path


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def read(stream):
    for line in stream:
        yield json.loads(line)


def key(row, n):
    return {"ordinal": n, "scenario": row["scenario"], "action": row["action"]}


def compare(rows, observations):
    absent = object()
    for n, (row, observed) in enumerate(itertools.zip_longest(rows, observations, fillvalue=absent), 1):
        if row is absent or observed is absent:
            raise ValueError(f"Row {n}: unequal number of actions and observations")
        expected = {**key(row, n), "actual": row["expect"]}
        if encode(expected) != encode(observed):
            raise ValueError(f"Row {n}: expected {encode(expected)}, received {encode(observed)}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("requests", "compare"))
    parser.add_argument("--vectors", type=Path, default=Path(__file__).with_name("traces.ndjson"))
    parser.add_argument("--scenario", help="Select one named history, with ordinals starting at one")
    args = parser.parse_args()
    with args.vectors.open(encoding="utf-8") as stream:
        rows = read(stream)
        if args.scenario:
            rows = [row for row in rows if row['scenario'] == args.scenario]
            if not rows:
                raise ValueError(f'Unknown scenario: {args.scenario}')
        if args.mode == "requests":
            for n, row in enumerate(rows, 1):
                print(encode(key(row, n)))
        else:
            compare(rows, read(sys.stdin))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError) as error:
        sys.exit(str(error))
