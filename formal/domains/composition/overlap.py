"""Release two independent authorized writes together. Observe only after both replies."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from threading import Barrier
from public import Fixture, Graph, KEY, LABEL, require


def overlap(origin, workspace):
    fixture = Fixture(origin, workspace)
    try:
        fixture.reset()
        port = fixture.port
        fixture.field_id = port.send(
            "POST",
            "/api/custom-fields",
            {"key": KEY, "label": LABEL, "type": "text"},
            201,
        )[1]["id"]
        barrier = Barrier(2, timeout=10)

        def send(method, suffix, payload):
            peer = Graph(origin, port.headers["x-workspace-slug"])
            try:
                barrier.wait()
                return peer.send(method, "/api/issues/" + fixture.a + suffix, payload)
            finally:
                peer.client.close()

        with ThreadPoolExecutor(max_workers=2) as executor:
            link = executor.submit(
                send, "POST", "/links", {"targetIssueId": fixture.b, "type": "blocks"}
            )
            write = executor.submit(
                send, "PATCH", "", {"title": "Revised", "customFields": {KEY: "amber"}}
            )
            ls, body = link.result()
            ws, updated = write.result()
        require(
            ls == 201 and ws == 200 and updated == {"ok": True},
            f"Unexpected joint outcomes {ls, ws}",
        )
        fixture.edge_id = body["id"]
        return fixture.read()
    finally:
        fixture.close_ports()
        fixture.admin.client.close()


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--disposable-origin", required=True)
    p.add_argument("--workspace", required=True)
    args = p.parse_args()
    print(json.dumps(overlap(args.disposable_origin, args.workspace), sort_keys=True))
