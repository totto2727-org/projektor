import { Predicate, Schema } from 'effect'
import { assert, describe, expect, test } from 'vite-plus/test'

import {
  authHeaders,
  seedGroupGrant,
  seedMember,
  seedProject,
  seedToken,
  seedUser,
  seedWorkspaceRoles,
} from '#api/test/helpers.ts'
import { requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { IdAndSlugResponse, readNativeJson } from '#api/test/response-json.ts'
import { resetRateLimitAndFetch } from '#api/test/wiki-api-fixture.ts'
import { ApiResults } from '#contracts/api-results.ts'
import {
  HTTP_BAD_REQUEST,
  HTTP_CONFLICT,
  HTTP_CREATED,
  HTTP_FORBIDDEN,
  HTTP_NOT_FOUND,
  HTTP_OK,
} from '#contracts/http-status.ts'

const Actor = Schema.Literals(['Owner', 'Admin', 'Member', 'Viewer', 'ForeignOwner'])
const PageScope = Schema.Literals(['WorkspacePage', 'ProjectPage'])
const Outcome = Schema.Literals(['NoOutcome', 'Accepted', 'Missing', 'Forbidden', 'NotTrashed', 'SlugConflict'])
const State = Schema.Struct({
  configured: Schema.Boolean,
  pageScope: PageScope,
  inTrash: Schema.Boolean,
  slugClaimed: Schema.Boolean,
  projectGrant: Schema.Boolean,
  actor: Actor,
  operation: Schema.Literals(['NoOperation', 'DeletePage', 'RestorePage']),
  outcome: Outcome,
})
const Action = Schema.Union([
  Schema.Struct({ name: Schema.Literal('create'), params: Schema.Struct({ scope: PageScope }) }),
  Schema.Struct({ name: Schema.Literal('changeGrant'), params: Schema.Struct({ enabled: Schema.Boolean }) }),
  Schema.Struct({ name: Schema.Literals(['claimSlug', 'releaseSlug']), params: Schema.Struct({}) }),
  Schema.Struct({ name: Schema.Literals(['delete', 'restore']), params: Schema.Struct({ requester: Actor }) }),
])
const VectorOutcome = Schema.Struct({ kind: Schema.Literals(['ok', 'requires_failed']), state: State })
const Vector = Schema.Struct({ state: Schema.String, action: Action, outcome: VectorOutcome })
const Conformance = Schema.Struct({
  spec: Schema.Literal('WikiTrash'),
  states: Schema.Array(Schema.Struct({ id: Schema.String, depth: Schema.Number, state: State })),
  vectors: Schema.Array(Vector),
})

type Step = typeof Action.Type
type Page = typeof IdAndSlugResponse.Type
type Fixture = Readonly<{
  headers: Record<typeof Actor.Type, ReturnType<typeof authHeaders>>
  projectId: string
  group: string
}>

const capture = import.meta.glob<unknown>('./wiki-trash-model.tmp.json', { eager: true, import: 'default' })
const isConformance = Schema.is(Conformance)

const advance = function advance(
  source: typeof Conformance.Type,
  state: typeof State.Type,
  step: Step,
): typeof State.Type {
  const entry = source.states.find((candidate) => JSON.stringify(candidate.state) === JSON.stringify(state))
  assert(Predicate.isNotNullish(entry), `Model state missing before ${step.name}`)
  const vector = source.vectors.find(
    (candidate) => candidate.state === entry.id && JSON.stringify(candidate.action) === JSON.stringify(step),
  )
  assert(vector?.outcome.kind === 'ok', `No enabled model vector for ${JSON.stringify(step)} from ${entry.id}`)
  return vector.outcome.state
}

const create = (scope: typeof PageScope.Type): Step => ({ name: 'create', params: { scope } })
const remove = (requester: typeof Actor.Type): Step => ({ name: 'delete', params: { requester } })
const restore = (requester: typeof Actor.Type): Step => ({ name: 'restore', params: { requester } })
const grant = (enabled: boolean): Step => ({ name: 'changeGrant', params: { enabled } })
const claimSlug: Step = { name: 'claimSlug', params: {} }
const releaseSlug: Step = { name: 'releaseSlug', params: {} }
const scenarios = [
  {
    name: 'workspace role and repeat request boundaries',
    steps: [
      create('WorkspacePage'),
      remove('Viewer'),
      remove('Member'),
      remove('Admin'),
      remove('Owner'),
      restore('Member'),
      restore('Owner'),
      restore('Admin'),
    ],
  },
  {
    name: 'foreign owner stays isolated while a slug is occupied',
    steps: [
      create('WorkspacePage'),
      remove('ForeignOwner'),
      restore('ForeignOwner'),
      remove('Owner'),
      claimSlug,
      remove('ForeignOwner'),
      restore('ForeignOwner'),
      restore('Viewer'),
      restore('Admin'),
      releaseSlug,
      restore('Owner'),
    ],
  },
  {
    name: 'project authority takes effect and revocation applies to the existing trash',
    steps: [
      create('ProjectPage'),
      remove('Member'),
      grant(true),
      remove('Member'),
      restore('Member'),
      remove('Member'),
      grant(false),
      restore('Member'),
      grant(true),
      restore('Member'),
    ],
  },
]

const statusByOutcome = {
  NoOutcome: undefined,
  Accepted: HTTP_OK,
  Missing: HTTP_NOT_FOUND,
  Forbidden: HTTP_FORBIDDEN,
  NotTrashed: HTTP_BAD_REQUEST,
  SlugConflict: HTTP_CONFLICT,
} satisfies Record<typeof Outcome.Type, number | undefined>

const initialDepth = 0
const api = 'http://localhost/api'
const content = 'Wiki model target must preserve its body'
const slug = 'wiki-trash-model-target'
const getPage = async (id: string, headers: HeadersInit): Promise<Response> =>
  resetRateLimitAndFetch(`${api}/wiki/${id}`, { headers })

const setup = async function setup(): Promise<Fixture> {
  const { workspace, owner, member, viewer } = await seedWorkspaceRoles()
  const foreign = await seedWorkspaceRoles()
  const admin = await seedUser(`admin-${workspace.slug}@example.com`)
  await seedMember(workspace.id, admin.id, 'admin')
  const headers = {
    Owner: authHeaders(owner.token, workspace.slug),
    Admin: authHeaders(await seedToken(workspace.id, admin.id), workspace.slug),
    Member: authHeaders(member.token, workspace.slug),
    Viewer: authHeaders(viewer.token, workspace.slug),
    ForeignOwner: authHeaders(foreign.owner.token, foreign.workspace.slug),
  }
  const project = await seedProject(workspace.id)
  const { groupId } = await seedGroupGrant(workspace.id, member.user.id, project.id, 'viewer')
  return { headers, projectId: project.id, group: `${api}/workspaces/${workspace.slug}/groups/${groupId}` }
}

const createPage = async function createPage(
  fixture: Fixture,
  projectId: string | undefined,
  replacement = false,
): Promise<Page> {
  const body = { title: replacement ? 'Replacement' : 'Target', content, slug, projectId }
  const response = await resetRateLimitAndFetch(
    `${api}/wiki`,
    requestOptionsWithBody('POST', fixture.headers.Owner, JSON.stringify(body)),
  )
  expect(response.status).toBe(HTTP_CREATED)
  const result = await readNativeJson(response, IdAndSlugResponse)
  expect(result.slug).toBe(slug)
  return result
}

const updateGrant = async function updateGrant(fixture: Fixture, enabled: boolean): Promise<void> {
  const { group, headers, projectId } = fixture
  const response = enabled
    ? await resetRateLimitAndFetch(
        `${group}/grants`,
        requestOptionsWithBody('PUT', headers.Owner, JSON.stringify({ projectId, role: 'admin' })),
      )
    : await resetRateLimitAndFetch(`${group}/grants/${projectId}`, { method: 'DELETE', headers: headers.Owner })
  expect(response.status).toBe(HTTP_OK)
  const details = await resetRateLimitAndFetch(group, { headers: headers.Owner })
  const { grants } = await readNativeJson(details, ApiResults.apiGetGroup)
  expect(grants.some((row) => row.projectId === projectId && row.role === 'admin')).toBe(enabled)
}

const expectVisibility = async function expectVisibility(
  page: Page,
  visible: boolean,
  headers: HeadersInit,
): Promise<void> {
  const response = await getPage(page.id, headers)
  expect(response.status).toBe(visible ? HTTP_OK : HTTP_NOT_FOUND)
  if (visible) {
    await expect(readNativeJson(response, ApiResults.apiGetWikiPage)).resolves.toMatchObject({
      id: page.id,
      slug,
      content,
    })
  }
}

const applyRequest = async function applyRequest(
  fixture: Fixture,
  page: Page,
  { step, outcome }: Readonly<{ step: Step; outcome: typeof Outcome.Type }>,
): Promise<void> {
  if (step.name === 'delete' || step.name === 'restore') {
    const route = step.name === 'delete' ? `wiki/${page.id}` : `wiki/trash/${page.id}/undelete`
    const response = await resetRateLimitAndFetch(`${api}/${route}`, {
      method: step.name === 'delete' ? 'DELETE' : 'POST',
      headers: fixture.headers[step.params.requester],
    })
    expect({ action: step, status: response.status }).toStrictEqual({ action: step, status: statusByOutcome[outcome] })
  }
}

type ReplayContext = Readonly<{ fixture: Fixture; source: typeof Conformance.Type }>
type ReplayState = Readonly<{ model: typeof State.Type; page?: Page; replacement?: Page | undefined }>

const replay = async function replay(
  { fixture, source }: ReplayContext,
  previous: ReplayState,
  [step, ...remaining]: Readonly<Step[]>,
): Promise<void> {
  if (Predicate.isNullish(step)) {
    return
  }

  const model = advance(source, previous.model, step)
  const page =
    step.name === 'create'
      ? await createPage(fixture, step.params.scope === 'ProjectPage' ? fixture.projectId : undefined)
      : previous.page
  assert(Predicate.isNotNullish(page), 'Trace must create a page first')
  const replacement = step.name === 'claimSlug' ? await createPage(fixture, undefined, true) : previous.replacement

  if (step.name === 'changeGrant') {
    await updateGrant(fixture, step.params.enabled)
  } else if (step.name === 'releaseSlug') {
    assert(Predicate.isNotNullish(replacement), 'Trace must first create the replacement')
    const response = await resetRateLimitAndFetch(`${api}/wiki/${replacement.id}`, {
      method: 'DELETE',
      headers: fixture.headers.Owner,
    })
    expect(response.status).toBe(HTTP_OK)
  } else {
    await applyRequest(fixture, page, { step, outcome: model.outcome })
  }
  await expectVisibility(page, !model.inTrash, fixture.headers.Owner)
  if (Predicate.isNotNullish(replacement)) {
    await expectVisibility(replacement, model.slugClaimed, fixture.headers.Owner)
  }

  await replay({ fixture, source }, { model, page, replacement }, remaining)
}

describe('wiki trash FSL conformance against the native API and D1', () => {
  test.for(scenarios)('$name', async ({ steps }) => {
    expect.hasAssertions()
    const source = capture['./wiki-trash-model.tmp.json']
    assert(isConformance(source), 'Generate the WikiTrash conformance artifact beside this test')
    const start = source.states.find(({ depth }) => depth === initialDepth)
    assert(Predicate.isNotNullish(start), 'Missing initial model state')
    await replay({ fixture: await setup(), source }, { model: start.state }, steps)
  })
})
