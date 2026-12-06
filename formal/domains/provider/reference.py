"""Independent single-issuer key adapter using concrete cache and cooldown deadlines."""

import argparse
import json
from pathlib import Path
import sys

MINUTE = 60_000
HOUR = 60 * MINUTE
EMPTY = "None"


class Down(Exception):
    pass


class Verifier:
    def __init__(self):
        self.now = HOUR
        self.source = "First"
        self.data = {}
        self.delay = 0
        self.users = set()
        self.result = "Fixture"
        self.io = []

    def cached(self, store):
        key, expiry = self.data.get(store, (EMPTY, 0))
        return key if self.now < expiry else EMPTY

    def put(self, store, key):
        self.data[store] = (key, self.now + HOUR)

    def fetch(self, up, writable):
        self.io.append("fetch")
        if not up:
            raise Down()
        self.io.append("putKV")
        if writable:
            self.put("shared", self.source)
        self.put("local", self.source)
        return self.source

    def key(self, up, readable, writable):
        hit = self.cached("local")
        if hit != EMPTY:
            return hit
        self.io.append("readKV")
        hit = self.cached("shared") if readable else EMPTY
        if hit != EMPTY:
            self.put("local", hit)
            return hit
        return self.fetch(up, writable)

    def login(self, up, readable, writable):
        try:
            key = self.key(up, readable, writable)
            if key != self.source and self.now >= self.delay:
                self.delay = self.now + MINUTE
                key = self.fetch(up, writable)
            if key != self.source:
                return "Unconfirmed"
            self.users.add("fixture-subject")
            return "Accepted"
        except Down:
            return "Unavailable"

    def action(self, cmd):
        self.io = []
        self.result = "Change"
        name = cmd["name"]
        if name == "rotate":
            self.source = "Second"
        elif name == "evictLocal":
            self.data.pop("local", None)
        elif name == "evictShared":
            self.data.pop("shared", None)
        elif name == "cooldownEnds":
            self.now = self.delay
        elif name == "login":
            self.result = self.login(**cmd["params"])
        else:
            raise ValueError(name)

    def snapshot(self):
        return dict(
            local=self.cached("local"),
            shared=self.cached("shared"),
            published=self.source,
            identity=bool(self.users),
            cooling=self.now < self.delay,
            result=self.result,
            **{k: k in self.io for k in ["readKV", "putKV", "fetch"]},
        )

    @classmethod
    def from_projection(cls, state):
        v = cls()
        v.source = state["published"]
        v.result = state["result"]
        for tier in ("local", "shared"):
            if state[tier] != EMPTY:
                v.put(tier, state[tier])
        if state["cooling"]:
            v.delay = v.now + MINUTE
        if state["identity"]:
            v.users.add("fixture-subject")
        return v


def validate(path):
    d = json.loads(Path(path).read_text())
    rows = {r["id"]: r["state"] for r in d["states"]}
    count = 0
    for row in d["vectors"]:
        if row["outcome"]["kind"] != "ok":
            continue
        count += 1
        v = Verifier.from_projection(rows[row["state"]])
        v.action(row["action"])
        if row["outcome"]["state"] != v.snapshot():
            raise ValueError((row, v.snapshot()))
    # Exact real-time boundaries on a concrete clock, distinct from model cut events.
    v = Verifier()
    assert v.login(True, True, True) == "Accepted"
    v.now += HOUR - 1
    assert v.login(False, True, True) == "Accepted"
    v.now += 1
    assert v.login(False, True, True) == "Unavailable"
    v = Verifier()
    assert v.login(True, True, True) == "Accepted"
    v.source = "Second"
    assert v.login(False, True, True) == "Unavailable"
    v.now += MINUTE - 1
    assert v.login(True, True, True) == "Unconfirmed"
    v.now += 1
    assert v.login(True, True, True) == "Accepted"
    print(
        f"{count} enabled provider transitions across {len(rows)} states matched timestamped records; TTL and retry boundary milliseconds checked"
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("graph")
    validate(p.parse_args().graph)
