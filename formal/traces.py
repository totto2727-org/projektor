"""Project reachable FSL transitions into language-neutral JSON Lines examples."""
import json
import sys


def action(name, **params):
    return {"name": name, "params": params}


PLANS = {
    "confinement-and-retention": [
        action("start", caller="Away"), action("removeObject", caller="Away"),
        action("start", caller="Home"), action("start", caller="Home"),
        action("finish"), action("setArchive", enabled=True), action("download", caller="Home"),
        action("download", caller="Away"), action("setArchive", enabled=False),
        action("removeObject", caller="Home"), action("download", caller="Home"),
        action("removeObject", caller="Home"),
    ],
    "public-private-visibility": [
        action("getPublic"), action("mintShare"), action("getPublic"), action("start", caller="Home"),
        action("finish"), action("setArchive", enabled=True), action("getPublic"), action("download", caller="Home"),
        action("setArchive", enabled=False), action("getPublic"), action("expireShare"), action("getPublic"),
        action("revokeShare"), action("mintShare"), action("revokeShare"), action("getPublic"),
    ],
    "concurrent-start-and-expiry": [
        action("raceStart"), action("expire"), action("removeObject", caller="Home"),
        action("heartbeat"), action("finish"),
    ],
}


SCENARIOS = {
    'ProjektorSystem': PLANS,
    'AccessKeyProvider': {
        'verified-provider-availability': [action('login',up=False,readable=True,writable=True),action('login',up=True,readable=False,writable=False),action('login',up=False,readable=False,writable=True),action('evictLocal'),action('login',up=True,readable=True,writable=True),action('evictLocal'),action('login',up=False,readable=True,writable=True),action('rotate'),action('login',up=False,readable=True,writable=True),action('login',up=True,readable=True,writable=True),action('evictLocal'),action('evictShared'),action('login',up=True,readable=True,writable=True),action('login',up=False,readable=True,writable=False)],
    },
    'IssueAggregate': {
        'link-before-value': list(map(action, ['write','define','link','write','link','forget','erase','forget','write'])),
        'value-before-link': list(map(action, ['define','write','link','unlink','link','write','forget','erase','forget'])),
    },
    'RealtimePublication': {
        'without-a-hub': [action('configure',on=False),action('open',upgrade=True),action('createIssue',transportOK=True),action('open',upgrade=False)],
        'topics-and-reconnect': [action('configure',on=True),action('open',upgrade=False),action('open',upgrade=True),action('subscribe',to='CommentsOnly'),action('createIssue',transportOK=True),action('subscribe',to='IssueFamily'),action('createIssue',transportOK=True),action('ping'),action('closeSocket'),action('open',upgrade=True),action('createIssue',transportOK=True),action('closeSocket')],
        'notification-loss': [action('configure',on=True),action('createIssue',transportOK=True),action('open',upgrade=True),action('subscribe',to='IssueFamily'),action('createIssue',transportOK=False),action('subscribe',to='ExactCreation'),action('createIssue',transportOK=True),action('subscribe',to='AllTopics'),action('ping'),action('closeSocket')],
    },
    'ColdNavigation': {
        'draft-recovery-and-bookmarks': list(map(action, [
            'createProject','home','followProject','listIssues','createIssue',
            'rejectTitle','followIssue','rejectTitle','revise','savedLink','byId',
            'home','followProject','listIssues','followIssue','rejectTitle','followIssue',
        ])),
        'id-edit-and-retry': list(map(action, [
            'createProject','listIssues','createIssue','byId','rejectTitle','rejectTitle',
            'savedLink','revise','byId','revise','home','followProject','listIssues','followIssue',
        ])),
    },
    'IssueRelations': {'two-issue-graph': [
        action('add',kind='Blocks',reverse=False,shape='ExtraSource'),
        action('add',kind='RelatesTo',reverse=True,shape='SelfTarget'),
        action('add',kind='Blocks',reverse=False,shape='UnknownTarget'),
        action('add',kind='BlockedBy',reverse=True,shape='KnownFields'),
        action('add',kind='Blocks',reverse=False,shape='KnownFields'),
        action('add',kind='BlockedBy',reverse=False,shape='KnownFields'),
        action('add',kind='RelatesTo',reverse=True,shape='KnownFields'),
        action('add',kind='RelatesTo',reverse=False,shape='KnownFields'),
        action('add',kind='Duplicates',reverse=False,shape='KnownFields'),
        action('add',kind='Duplicates',reverse=True,shape='KnownFields'),
        action('remove',kind='Duplicates',reverse=True), action('remove',kind='Duplicates',reverse=False),
        action('deleteA'), action('remove',kind='Blocks',reverse=False),
    ]},
    'ToolDiscovery': {'discovery-and-version': [
        action('list', filter='Everything'), action('list', filter='OneDomain'), action('list', filter='TwoDomains'),
        action('workflow', surface='Rest', version='Absent', filter='Everything'),
        action('workflow', surface='Mcp', version='Same', filter='OneDomain'), action('list',filter='Unrecognized'),
        action('workflow', surface='Mcp',version='Different',filter='OneDomain'),
        action('workflow', surface='Rest',version='Same',filter='Everything'),
    ]},
    'SprintPlanning': {'api-sprint-lifecycle': [
        action('complete'), action('create'), action('complete'), action('move',ids='UnknownOnly'),
        action('move',ids='LocalAndForeign'), action('move',ids='LocalAndUnknown'),
        action('patch',to='Active'), action('complete'), action('complete'), action('patch',to='Planned'),
        action('remove', deleteOK=True), action('remove',deleteOK=True),
    ]},
}


def key(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def project(source):
    if source["spec"] not in SCENARIOS or source["result"] != "conformance":
        raise ValueError("Unexpected FSL model or artifact")
    ids = {key(s["state"]): s["id"] for s in source["states"]}
    vectors = {(v["state"], key(v["action"])): v["outcome"] for v in source["vectors"]}
    initial, = [s["state"] for s in source["states"] if s["depth"] == 0]
    for scenario, commands in SCENARIOS[source["spec"]].items():
        state = initial
        yield {"scenario": scenario, "action": action("reset"), "expect": state}
        for command in commands:
            result = vectors[ids[key(state)], key(command)]
            if result["kind"] != "ok":
                raise ValueError(f"Disabled transition in {scenario}: {command}")
            state = result["state"]
            yield {"scenario": scenario, "action": command, "expect": state}


if __name__ == "__main__":
    for row in project(json.load(sys.stdin)):
        print(key(row))
