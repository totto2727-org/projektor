import { Predicate } from 'effect'
import { describe, expect, test } from 'vite-plus/test'

import { IdAndSlugResponse, readNativeJson } from '#api/test/response-json.ts'
import { resetRateLimitAndFetch } from '#api/test/wiki-api-fixture.ts'
import { HTTP_BAD_REQUEST, HTTP_CREATED, HTTP_OK } from '#contracts/http-status.ts'

import {
  API,
  emitObserved,
  expectMcpOk,
  expectStatus,
  seedAdminAndCollaborator,
  sendJsonAndExpect,
  TreeNodeList,
} from './replay-helpers.ts'
import type { ActorFixture } from './replay-helpers.ts'

const SCENARIO = 'hierarchy-cycle-rejection'

interface NodeRef {
  id: string
  slug: string
}

const createNode = async function createNode(admin: ActorFixture, title: string, nodeSlug: string): Promise<NodeRef> {
  const res = await sendJsonAndExpect({
    method: 'POST',
    url: `${API}/wiki`,
    headers: admin.headers,
    body: { title, slug: nodeSlug, content: title },
    expectedStatus: HTTP_CREATED,
  })
  return readNativeJson(res, IdAndSlugResponse)
}

const moveNode = async function moveNode(
  admin: ActorFixture,
  move: Readonly<{ nodeSlug: string; parentId: string | null; expectedStatus: number }>,
): Promise<void> {
  await sendJsonAndExpect({
    method: 'PUT',
    url: `${API}/wiki/${move.nodeSlug}`,
    headers: admin.headers,
    body: { parent: Predicate.isNullish(move.parentId) ? { kind: 'root' } : { kind: 'page', parentId: move.parentId } },
    expectedStatus: move.expectedStatus,
  })
}

const verifyCycleAndSelfRejection = async function verifyCycleAndSelfRejection(
  admin: ActorFixture,
  nodes: Readonly<{ nodeA: NodeRef; nodeB: NodeRef; nodeC: NodeRef }>,
): Promise<void> {
  await moveNode(admin, { nodeSlug: nodes.nodeB.slug, parentId: nodes.nodeA.id, expectedStatus: HTTP_OK })
  emitObserved({
    spec: 'WikiHierarchy',
    scenario: SCENARIO,
    action: { name: 'move', params: { node: 'B', targetParent: 'NodeA' } },
    observed: { parentA: 'Root', parentB: 'NodeA', parentC: 'Root', outcome: 'Accepted' },
  })

  await moveNode(admin, { nodeSlug: nodes.nodeC.slug, parentId: nodes.nodeB.id, expectedStatus: HTTP_OK })
  emitObserved({
    spec: 'WikiHierarchy',
    scenario: SCENARIO,
    action: { name: 'move', params: { node: 'C', targetParent: 'NodeB' } },
    observed: { parentA: 'Root', parentB: 'NodeA', parentC: 'NodeB', outcome: 'Accepted' },
  })

  await moveNode(admin, { nodeSlug: nodes.nodeA.slug, parentId: nodes.nodeA.id, expectedStatus: HTTP_BAD_REQUEST })
  emitObserved({
    spec: 'WikiHierarchy',
    scenario: SCENARIO,
    action: { name: 'move', params: { node: 'A', targetParent: 'NodeA' } },
    observed: { parentA: 'Root', parentB: 'NodeA', parentC: 'NodeB', outcome: 'SelfParent' },
  })

  await moveNode(admin, { nodeSlug: nodes.nodeA.slug, parentId: nodes.nodeC.id, expectedStatus: HTTP_BAD_REQUEST })
  emitObserved({
    spec: 'WikiHierarchy',
    scenario: SCENARIO,
    action: { name: 'move', params: { node: 'A', targetParent: 'NodeC' } },
    observed: { parentA: 'Root', parentB: 'NodeA', parentC: 'NodeB', outcome: 'Cycle' },
  })
}

const verifyTrashParentAndMcp = async function verifyTrashParentAndMcp(
  admin: ActorFixture,
  nodes: Readonly<{ nodeB: NodeRef; nodeC: NodeRef }>,
): Promise<void> {
  await expectStatus(
    resetRateLimitAndFetch(`${API}/wiki/${nodes.nodeC.slug}`, { method: 'DELETE', headers: admin.headers }),
    HTTP_OK,
  )
  emitObserved({
    spec: 'WikiHierarchy',
    scenario: SCENARIO,
    action: { name: 'trash', params: { node: 'C' } },
    observed: { trashedC: true, parentC: 'Root', outcome: 'Accepted' },
  })

  await moveNode(admin, { nodeSlug: nodes.nodeB.slug, parentId: nodes.nodeC.id, expectedStatus: HTTP_BAD_REQUEST })
  emitObserved({
    spec: 'WikiHierarchy',
    scenario: SCENARIO,
    action: { name: 'move', params: { node: 'B', targetParent: 'NodeC' } },
    observed: { parentA: 'Root', parentB: 'NodeA', parentC: 'Root', outcome: 'TrashedParent' },
  })

  const treeRes = await expectStatus(resetRateLimitAndFetch(`${API}/wiki/tree`, { headers: admin.headers }), HTTP_OK)
  await readNativeJson(treeRes, TreeNodeList)
  await expectStatus(resetRateLimitAndFetch(`${API}/wiki/trash`, { headers: admin.headers }), HTTP_OK)
  await expectMcpOk(admin, { name: 'wiki_tree', arguments: {} })
  await expectMcpOk(admin, { name: 'list_wiki_trash', arguments: {} })
  await expectMcpOk(admin, { name: 'undelete_wiki_page', arguments: { id: nodes.nodeC.id } })
  emitObserved({
    spec: 'WikiHierarchy',
    scenario: SCENARIO,
    action: { name: 'restore', params: { node: 'C' } },
    observed: { trashedC: false, outcome: 'Accepted' },
  })
  await expectMcpOk(admin, { name: 'delete_wiki_page', arguments: { slug: nodes.nodeC.slug } })
}

describe('WikiHierarchy FSL conformance against native D1, REST API, and MCP', () => {
  test('replays deep chain moves, self-parent and 3-node ancestor-cycle rejection, and trashed-parent rejection', async () => {
    expect.hasAssertions()
    const { admin } = await seedAdminAndCollaborator()
    const nodeA = await createNode(admin, 'Node A', 'hier-node-a')
    const nodeB = await createNode(admin, 'Node B', 'hier-node-b')
    const nodeC = await createNode(admin, 'Node C', 'hier-node-c')
    await verifyCycleAndSelfRejection(admin, { nodeA, nodeB, nodeC })
    await verifyTrashParentAndMcp(admin, { nodeB, nodeC })
  })
})
