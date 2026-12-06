"""Portable record + live-subscription reference. No imports from the Worker implementation."""

import argparse
from collections import defaultdict, deque
from copy import deepcopy
import json
import sys

TOPICS = {
    "AllTopics": [],
    "IssueFamily": ["issue.*"],
    "CommentsOnly": ["comment.*"],
    "ExactCreation": ["issue.created"],
}


def accepts(patterns, topic):
    return not patterns or any(
        (topic == pattern[:-2] or topic.startswith(pattern[:-1]))
        if pattern.endswith(".*")
        else topic == pattern
        for pattern in patterns
    )


class World:
    def __init__(self):
        self.binding = None
        self.records = []
        self.sockets = {}
        self.last = "Fixture"

    def open(self, client, upgrade):
        if not self.binding:
            return "NotEnabled"
        if not upgrade:
            return "UpgradeRequired"
        self.sockets[client] = {"topics": [], "inbox": []}
        return "Upgraded"

    def subscribe(self, client, patterns):
        self.sockets[client]["topics"] = list(patterns)
        return "Acknowledged"

    def publish(self, event):
        count = 0
        for socket in self.sockets.values():
            if accepts(socket["topics"], event["type"]):
                socket["inbox"].append(event)
                count += 1
        return count

    def create(self, writable):
        number = len(self.records) + 1
        record = {
            "id": f"issue:{number}",
            "number": number,
            "title": "Notification candidate",
            "status": "todo",
        }
        self.records.append(record)
        if self.binding and writable:
            self.publish(
                {
                    "type": "issue.created",
                    "workspaceId": "home",
                    "projectId": "local",
                    "timestamp": 7,
                    "data": dict(record),
                }
            )

    def step(self, cmd):
        name, params = cmd["name"], cmd["params"]
        if name == "reset":
            return
        if name == "configure":
            self.binding = params["on"]
            self.last = "Ready"
        elif name == "open":
            self.last = self.open("reader", params["upgrade"])
        elif name == "subscribe":
            self.last = self.subscribe("reader", TOPICS[params["to"]])
        elif name == "ping":
            self.last = "Pong"
        elif name == "closeSocket":
            del self.sockets["reader"]
            self.last = "ClosedNormally"
        elif name == "createIssue":
            self.create(params["transportOK"])
            inbox = self.sockets.get("reader", {}).get("inbox", [])
            self.last = "Published" if inbox else "SavedWithoutFrame"
            inbox.clear()
        else:
            raise ValueError(name)

    def view(self):
        client = self.sockets.get("reader")
        filter_name = (
            "Closed"
            if client is None
            else next(k for k, v in TOPICS.items() if v == client["topics"])
        )
        binding = (
            "Undecided"
            if self.binding is None
            else ("Enabled" if self.binding else "Disabled")
        )
        return {
            "last": self.last,
            "saved": len(self.records),
            "binding": binding,
            "subscription": filter_name,
        }


def verify(source):
    if source["spec"] != "RealtimePublication" or source["result"] != "conformance":
        raise ValueError("Unexpected model")
    key = lambda value: json.dumps(value, sort_keys=True)
    ids = {key(s["state"]): s["id"] for s in source["states"]}
    graph = defaultdict(list)
    for vector in source["vectors"]:
        if vector["outcome"]["kind"] == "ok":
            graph[vector["state"]].append(vector)
    world = World()
    root = ids[key(world.view())]
    known = {root}
    queue = deque([(root, world)])
    edges = 0
    while queue:
        state, current = queue.popleft()
        for vector in graph[state]:
            edges += 1
            candidate = deepcopy(current)
            candidate.step(vector["action"])
            actual = candidate.view()
            expected = vector["outcome"]["state"]
            if actual != expected:
                raise ValueError((state, vector["action"], actual, expected))
            next_id = ids[key(expected)]
            if next_id not in known:
                known.add(next_id)
                queue.append((next_id, candidate))
    if known != set(ids.values()):
        raise ValueError("Unvisited states")
    print(
        f"{edges} enabled realtime transitions matched records and subscriptions over {len(known)} states"
    )


def read(stream):
    current = None
    for line in stream:
        row = json.loads(line)
        if row["action"]["name"] == "reset":
            current = World()
        current.step(row["action"])
        print(json.dumps(dict(row, actual=current.view()), sort_keys=True), flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("mode", choices=["verify", "replay"])
    if p.parse_args().mode == "verify":
        verify(json.load(sys.stdin))
    else:
        read(sys.stdin)
