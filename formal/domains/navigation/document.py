"""Read ordinary SSR HTML links, form defaults and text; do not run target scripts."""

from dataclasses import dataclass, field
from html.parser import HTMLParser


@dataclass
class Node:
    tag: str
    attrs: dict
    children: list = field(default_factory=list)

    def all(self, tag, **attrs):
        if self.tag == tag and all(self.attrs.get(k) == v for k, v in attrs.items()):
            yield self
        for child in self.children:
            if isinstance(child, Node):
                yield from child.all(tag, **attrs)

    def one(self, tag, **attrs):
        rows = list(self.all(tag, **attrs))
        if len(rows) != 1:
            raise ValueError(f"Expected one {tag} {attrs}: found {len(rows)}")
        return rows[0]

    def text(self):
        return "".join(n.text() if isinstance(n, Node) else n for n in self.children)

    def link(self, label):
        urls = {a.attrs["href"] for a in self.all("a") if a.text().strip() == label}
        if len(urls) != 1:
            raise ValueError(f"Expected one destination for {label!r}: {urls}")
        return urls.pop()

    def inputs(self):
        result = {
            n.attrs["name"]: n.attrs.get("value", "")
            for n in self.all("input")
            if "name" in n.attrs and "disabled" not in n.attrs
        }
        result.update({n.attrs["name"]: n.text() for n in self.all("textarea")})
        for n in self.all("select"):
            opts = list(n.all("option"))
            selected = next((o for o in opts if "selected" in o.attrs), opts[0])
            result[n.attrs["name"]] = selected.attrs["value"]
        return result


class Document(HTMLParser):
    void = set(
        "area base br col embed hr img input link meta param source track wbr".split()
    )

    def __init__(self, html):
        super().__init__()
        self.root = Node("document", {})
        self.stack = [self.root]
        self.feed(html)
        self.close()

    def handle_starttag(self, tag, attrs):
        node = Node(tag, dict(attrs))
        self.stack[-1].children.append(node)
        if tag not in self.void:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in self.void:
            self.handle_endtag(tag)

    def handle_data(self, data):
        self.stack[-1].children.append(data)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                return
