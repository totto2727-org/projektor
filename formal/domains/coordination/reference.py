"""Independent Python reference model for AgentCoordination."""
import argparse
import json
import sys


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def holder_of(agent):
    return "HeldByA" if agent == "AgentA" else "HeldByB"


class CoordinationMachine:
    def __init__(self):
        self.reset()

    def reset(self):
        self.sessA = "Absent"
        self.sessB = "Absent"
        self.lease1 = "Nobody"
        self.lease2 = "Nobody"
        self.claimX = "Nobody"
        self.claimY = "Nobody"
        self.wsInbox = False
        self.issueInbox = False
        self.outcome = "Fixture"

    def snapshot(self):
        return {
            "claimX": self.claimX,
            "claimY": self.claimY,
            "issueInbox": self.issueInbox,
            "lease1": self.lease1,
            "lease2": self.lease2,
            "outcome": self.outcome,
            "sessA": self.sessA,
            "sessB": self.sessB,
            "wsInbox": self.wsInbox,
        }

    def _session(self, agent):
        return self.sessA if agent == "AgentA" else self.sessB

    def _set_session(self, agent, value):
        if agent == "AgentA":
            self.sessA = value
        else:
            self.sessB = value

    def step(self, action):
        name = action["name"]
        params = action.get("params", {})
        if name == "reset":
            self.reset()
        elif name == "register":
            agent = params["agent"]
            if self._session(agent) != "Absent":
                raise ValueError(f"Agent {agent} already registered")
            self._set_session(agent, "Live")
            self.outcome = "Created"
        elif name == "heartbeat":
            agent = params["agent"]
            state = self._session(agent)
            if state == "Absent":
                raise ValueError(f"Agent {agent} not registered")
            self.outcome = "Ok" if state == "Live" else "Missing"
        elif name == "end":
            agent = params["agent"]
            if self._session(agent) != "Live":
                raise ValueError(f"Agent {agent} is not live")
            h = holder_of(agent)
            self._set_session(agent, "Ended")
            if self.lease1 == h:
                self.lease1 = "Nobody"
            if self.lease2 == h:
                self.lease2 = "Nobody"
            if self.claimX == h:
                self.claimX = "Nobody"
            if self.claimY == h:
                self.claimY = "Nobody"
            self.outcome = "Ok"
        elif name == "claimIssue":
            agent = params["agent"]
            issue = params["issue"]
            state = self._session(agent)
            if state == "Absent":
                raise ValueError(f"Agent {agent} not registered")
            if state == "Ended":
                self.outcome = "Invalid"
            elif (issue == "Issue1" and self.lease1 != "Nobody") or (
                issue == "Issue2" and self.lease2 != "Nobody"
            ):
                self.outcome = "Conflict"
            elif self.lease1 != "Nobody" or self.lease2 != "Nobody":
                self.outcome = "WipCap"
            else:
                if issue == "Issue1":
                    self.lease1 = holder_of(agent)
                else:
                    self.lease2 = holder_of(agent)
                self.outcome = "Created"
        elif name == "releaseIssue":
            agent = params["agent"]
            issue = params["issue"]
            if self._session(agent) == "Absent":
                raise ValueError(f"Agent {agent} not registered")
            h = holder_of(agent)
            if issue == "Issue1" and self.lease1 == h:
                self.lease1 = "Nobody"
                self.outcome = "Ok"
            elif issue == "Issue2" and self.lease2 == h:
                self.lease2 = "Nobody"
                self.outcome = "Ok"
            else:
                self.outcome = "Missing"
        elif name == "claimFile":
            agent = params["agent"]
            target = params["target"]
            if self._session(agent) != "Live":
                raise ValueError(f"Agent {agent} is not live")
            h = holder_of(agent)
            if target == "PathX":
                if self.claimX != "Nobody":
                    self.outcome = "Conflict"
                else:
                    self.claimX = h
                    self.outcome = "Created"
            elif target == "PathY":
                if self.claimY != "Nobody":
                    self.outcome = "Conflict"
                else:
                    self.claimY = h
                    self.outcome = "Created"
            elif target == "BothPaths":
                if self.claimX != "Nobody" or self.claimY != "Nobody":
                    self.outcome = "Conflict"
                else:
                    self.claimX = h
                    self.claimY = h
                    self.outcome = "Created"
            else:
                raise ValueError(f"Unknown target {target}")
        elif name == "releaseFile":
            path = params["path"]
            if path == "OnlyX":
                self.claimX = "Nobody"
            elif path == "OnlyY":
                self.claimY = "Nobody"
            else:
                raise ValueError(f"Unknown path {path}")
            self.outcome = "Ok"
        elif name == "postMessage":
            caller = params["caller"]
            scope = params["scope"]
            if caller == "Away" and scope == "IssueInbox":
                self.outcome = "Missing"
            else:
                if caller == "Home" and scope == "WorkspaceInbox":
                    self.wsInbox = True
                elif caller == "Home" and scope == "IssueInbox":
                    self.issueInbox = True
                self.outcome = "Created"
        elif name == "listMessages":
            caller = params["caller"]
            scope = params["scope"]
            self.outcome = "Missing" if caller == "Away" and scope == "IssueInbox" else "Ok"
        else:
            raise ValueError(f"Unknown action {name}")
        return self.snapshot()


def replay(stream):
    machine = CoordinationMachine()
    for line in stream:
        row = json.loads(line)
        actual = machine.step(row["action"])
        print(encode({**row, "actual": actual}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("replay",))
    args = parser.parse_args()
    if args.mode == "replay":
        replay(sys.stdin)


if __name__ == "__main__":
    main()
