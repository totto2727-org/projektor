"""Replay the cold document port. Only disposable loopback fixtures are permitted."""

import argparse
from http.client import HTTPConnection
import json
from pathlib import Path
import sys
from urllib.parse import parse_qs, urlencode, urljoin, urlsplit
from uuid import uuid4
from document import Document

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "relations"))
from driver import Graph

PROJECT = "Navigation Project"
TITLES = {"Original": "First issue", "Revised": "Renamed: issue!"}
SLUGS = {"Original": "first-issue", "Revised": "renamed-issue"}
BODIES = {"Original": "Initial detail", "Revised": "Revised detail"}
DRAFT = "Unsaved <draft> & notes"
KEY = "NAV"


def require(condition, message):
    if not condition:
        raise ValueError(message)


class Reader:
    def __init__(self, origin):
        Graph(
            origin, "unused"
        ).client.close()  # Same strict origin grammar as other ports.
        self.origin = origin
        self.target = urlsplit(origin)

    def http(self, path, fields=None):
        url = urlsplit(urljoin(self.origin, path))
        require(
            (url.scheme, url.netloc) == (self.target.scheme, self.target.netloc),
            "Off-origin address",
        )
        conn = HTTPConnection(url.hostname, url.port, timeout=10)
        try:
            method = "GET" if fields is None else "POST"
            headers = (
                {}
                if fields is None
                else {
                    "Content-Type": "application/x-www-form-urlencoded",
                    "Origin": self.origin,
                }
            )
            path = url.path + ("?" + url.query if url.query else "")
            conn.request(
                method, path, None if fields is None else urlencode(fields), headers
            )
            response = conn.getresponse()
            return (
                response.status,
                {key.lower(): value for key, value in response.getheaders()},
                response.read().decode("utf-8"),
            )
        finally:
            conn.close()

    def read(self, path):
        status, headers, html = self.http(path)
        require(
            status == 200 and "text/html" in headers.get("content-type", ""),
            f"GET {path}: {status}",
        )
        return Document(html).root


class Public:
    def __init__(self, web, api, home):
        self.web = Reader(web)
        self.admin = Graph(api, home)

    def reset(self):
        self.ws = "cold-" + uuid4().hex[:10]
        self.admin.send(
            "POST", "/api/workspaces", {"name": self.ws, "slug": self.ws}, 201
        )
        self.home = "/?" + urlencode({"workspace": self.ws})
        self.issue_id = self.project_id = None
        self.get(self.home)

    def get(self, path):
        self.url = path
        self.doc = self.web.read(path)
        return "Read"

    def submit(self, path, **values):
        form = self.doc.one("form", action=path)
        require(form.attrs["method"].lower() == "post", "Not a native POST")
        fields = form.inputs()
        require(
            set(values) <= fields.keys(),
            f"Unknown fields: {set(values) - fields.keys()}",
        )
        status, headers, html = self.web.http(
            form.attrs["action"], dict(fields, **values)
        )
        if status == 303:
            require(
                "private" in headers.get("cache-control", ""),
                "Missing private redirect",
            )
            self.get(headers["location"])
            return "SeeOther"
        require(
            status == 400 and "text/html" in headers.get("content-type", ""),
            f"POST {path}: {status}",
        )
        self.url, self.doc = path, Document(html).root
        return "BadRequest"

    def detail(self, issue):
        return f"/projects/{KEY}/issues/1/{SLUGS[issue]}?" + urlencode(
            {"workspace": self.ws}
        )

    def by_id(self):
        return "/issues/view?" + urlencode({"workspace": self.ws, "id": self.issue_id})

    def published(self):
        # Read independently through fresh HTTP connections, not a draft or command's reply.
        catalog = self.web.read(self.home)
        links = [a.attrs["href"] for a in catalog.all("a") if a.text() == PROJECT]
        if not links:
            return False, "Absent", None
        (project,) = links
        target = urlsplit(project)
        query = parse_qs(target.query)
        require(
            target.path.startswith("/projects/view/")
            and query["workspace"] == [self.ws],
            "Wrong catalog link",
        )
        (pid,) = query["projectId"]
        require(pid and self.project_id in (None, pid), "Project identity changed")
        self.project_id = pid
        overview = self.web.read(project)
        listing = overview.one("nav", **{"aria-label": "Project"}).link("Issues")
        rows = self.web.read(listing)
        links = [
            (kind, a.attrs["href"])
            for kind, title in TITLES.items()
            for a in rows.all("a")
            if a.text() == title
        ]
        if not links:
            return True, "Absent", project
        ((kind, link),) = links
        require(link == self.detail(kind), "List href not canonical")
        detail = self.web.read(link)
        self.detail_fields(detail, kind)
        return True, kind, project

    def detail_fields(self, doc, kind):
        require(doc.one("h1").text() == TITLES[kind], "Wrong rendered heading")
        data = doc.one("form", action="/issues/edit").inputs()
        require(
            data["workspaceSlug"] == self.ws and data["projectId"] == self.project_id,
            "Lost scope",
        )
        require(
            data["title"] == TITLES[kind] and data["body"] == BODIES[kind],
            "Saved title/body disagreement",
        )
        require(
            doc.one("div", id="projektor-markdown-issue").text().strip()
            == BODIES[kind],
            "Wrong rendered body",
        )
        require(
            data["issueId"] and self.issue_id in (None, data["issueId"]),
            "Issue identity changed",
        )
        self.issue_id = data["issueId"]

    def observe(self, exchange):
        project, kind, project_link = self.published()
        url = urlsplit(self.url)
        query = parse_qs(url.query)
        retained = False
        if url.path == "/issues/edit":
            screen = "RejectedEdit"
            form = self.doc.one("form", action=url.path)
            inputs = form.inputs()
            require(
                inputs["issueId"] == self.issue_id
                and inputs["projectId"] == self.project_id
                and inputs["workspaceSlug"] == self.ws,
                "Rejected form lost identity",
            )
            require(
                self.doc.one("h1").text() == "Issue edit not saved"
                and form.one("p", role="alert").text()
                and form.link("Cancel and return to issue") == self.detail(kind),
                "Missing error or cancellation destination",
            )
            retained = inputs["title"] == "   " and inputs["body"] == DRAFT
        else:
            require(query.get("workspace") == [self.ws], "Workspace lost")
            if url.path == "/":
                screen = "Home"
            elif url.path.startswith("/projects/view/"):
                require(
                    self.url == project_link and self.doc.one("h1").text() == PROJECT,
                    "Redirect disagrees with catalog",
                )
                screen = "Project"
            elif url.path == "/issues":
                require(
                    query.get("projectId") == [self.project_id]
                    and self.doc.one("form", action="/issues/create").inputs()[
                        "projectId"
                    ]
                    == self.project_id,
                    "Collection lost selected project",
                )
                screen = "Listing"
            else:
                self.detail_fields(self.doc, kind)
                if self.url == self.detail("Original"):
                    screen = "FirstUrl"
                elif self.url == self.detail("Revised"):
                    screen = "RevisedUrl"
                elif url.path == "/issues/view" and query.get("id") == [self.issue_id]:
                    screen = "ById"
                else:
                    raise ValueError("Unexpected issue address")
        return dict(
            screen=screen,
            project=project,
            issue=kind,
            retained=retained,
            exchange=exchange,
        )

    def action(self, name):
        if name == "reset":
            self.reset()
            return "Read"
        if name == "home":
            return self.get(self.home)
        if name == "createProject":
            return self.submit(
                "/projects/new", name=PROJECT, key=KEY, workspaceSlug=self.ws
            )
        if name == "followProject":
            return self.get(self.doc.link(PROJECT))
        if name == "listIssues":
            return self.get(
                self.doc.one("nav", **{"aria-label": "Project"}).link("Issues")
            )
        if name == "createIssue":
            return self.submit(
                "/issues/create", title=TITLES["Original"], body=BODIES["Original"]
            )
        if name == "followIssue":
            labels = [
                TITLES["Original"],
                TITLES["Revised"],
                "Cancel and return to issue",
            ]
            urls = {a.attrs["href"] for a in self.doc.all("a") if a.text() in labels}
            (url,) = urls
            return self.get(url)
        if name == "rejectTitle":
            return self.submit("/issues/edit", title="   ", body=DRAFT)
        if name == "revise":
            return self.submit(
                "/issues/edit", title=TITLES["Revised"], body=BODIES["Revised"]
            )
        if name == "savedLink":
            return self.get(self.detail("Original"))
        if name == "byId":
            return self.get(self.by_id())
        raise ValueError(name)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    for arg in ("disposable-web", "disposable-api", "workspace"):
        p.add_argument("--" + arg, required=True)
    a = p.parse_args()
    target = Public(a.disposable_web, a.disposable_api, a.workspace)
    for line in sys.stdin:
        row = json.loads(line)
        print(
            json.dumps(
                dict(row, actual=target.observe(target.action(row["action"]["name"]))),
                sort_keys=True,
            ),
            flush=True,
        )
