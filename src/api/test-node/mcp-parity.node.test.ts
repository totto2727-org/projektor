/*
 * PROJ-623: mechanical parity across the four tool surfaces.
 *
 * Parity used to be held by convention plus two hand-written spot checks in mcp.test.ts
 * (issues and wiki — 2 of 22 domains), and mcp/catalog.ts carried a comment asking a
 * human to keep its order in sync with the runtime registry by hand. This test replaces
 * both with a check that fails the build.
 *
 * The four surfaces:
 *   1. service functions   src/services/commands/*.ts — the operations that exist at all
 *   2. REST routes         src/api/routes/*.ts   — the browser/HTTP surface
 *   3. runtime MCP registry src/api/mcp/core-tools.ts — what tools/call can actually dispatch
 *   4. grouped catalog     src/api/mcp/catalog.ts — the domain-grouped tool registry
 *
 * This runs in node, not workerd: it reads the repo's own source off disk, and workerd
 * has no node:fs. See the `projects` block in root vite.config.ts.
 */

// oxlint-disable-next-line rules/no-node-imports -- Fixture modules and checked surface roots use the same native filenames as the source index.
import nodePath from 'node:path'

import { Iterable } from 'effect'
import { beforeAll, describe, expect, test } from 'vite-plus/test'

import { TOOL_DOMAINS } from '#api/mcp/catalog.ts'
import { coreMCPTools } from '#api/mcp/core-tools.ts'

import { SRC, COMMANDS, sourceModule, indexCoreMethods } from './architecture/mcp-parity-source.ts'
import {
  domainOperations,
  exportedDomainFunctions,
  indexDomainFunctions,
  indexToolOperations,
  fileIoCalls,
  FILE_IO_WRAPPERS,
  serviceOperationsUsedIn,
} from './architecture/mcp-parity-trace.ts'

/*
 * ---------------------------------------------------------------------------
 * Deliberate exceptions.
 *
 * Note what is NOT here: internal helpers. A service function referenced by neither
 * src/mcp nor src/routes is internal *by construction*, so it needs no entry — which is
 * why this list stays short as the codebase grows. Only an operation deliberately
 * exposed on one surface but not the other has to be named, and every name carries its
 * reason. A stale entry (one that no longer applies) fails the test too, so the list
 * shrinks when a gap is closed instead of quietly rotting.
 * ---------------------------------------------------------------------------
 */

/** MCP tools with no REST equivalent. Each is a real parity gap, tracked in PROJ-633. */
const MCP_ONLY: Record<string, string> = {
  'projects.ts:listProjects':
    'workspace-scoped list; the REST surface serves the cross-workspace listProjectsAcrossWorkspaces instead',
}

/**
 * REST operations with no MCP tool. Browser-only by design unless noted — auth, upload
 * plumbing, and public ingest have no agent-facing meaning.
 */
const REST_ONLY: Record<string, string> = {
  // Auth / token plumbing — an agent authenticates, it does not mint credentials.
  'user-tokens.ts:getUserWorkspaces': 'session bootstrap for the browser',
  'user-tokens.ts:createUserToken': 'personal access tokens are minted by a human in the UI',
  'user-tokens.ts:deleteUserToken': "revoking a human's own PAT is a UI action",
  'workspaces.ts:createToken': 'workspace API tokens are minted by a human in the UI',
  'workspaces.ts:listTokens': 'token inventory is a human audit view',
  'workspaces.ts:revokeToken': 'revoking a workspace token is a human action',
  'workspaces.ts:getWorkspaceMcpInfo': 'connection instructions for a human setting up a client',
  // Public share links — issued by a human, consumed anonymously.
  'share.ts:createShareToken': 'public share links are issued by a human',
  'share.ts:getSharedIssue': 'anonymous read path, no workspace auth',
  'share.ts:getSharedLogo': 'streams bytes for the browser, no JSON operation',
  'share.ts:revokeShareToken': 'revoking a public share link is a human action',
  // Upload plumbing — multipart/quota mechanics, not operations.
  'files.ts:uploadStoredAttachment': 'binary multipart upload and R2 I/O remain HTTP-only, not a JSON-RPC contract',
  'files.ts:getStoredAttachment': 'binary R2 download remains HTTP-only, not a JSON-RPC contract',
  'files.ts:deleteStoredAttachment': 'R2 I/O wrapper; its metadata deletion operation is exposed on both surfaces',
  'files.ts:storageQuotaBytes': 'quota arithmetic used by the upload route',
  'files.ts:assertUploadAllowed': 'upload precondition check',
  'files.ts:recordUpload': 'second half of the multipart upload handshake',
  'files.ts:getAttachmentForDownload':
    'streams bytes for the browser; the metadata-shaped read is getAttachment, on both surfaces',
  // Feedback: public ingest is anonymous, triage is a human review queue.
  'feedback.ts:hashFeedbackToken': 'ingest token hashing',
  'feedback.ts:submitFeedback': 'anonymous public ingest, no workspace auth',
  'feedback.ts:bulkMarkReviewed': 'human triage action (PROJ-634)',
  'feedback.ts:bulkConvertToIssue': 'human triage action (PROJ-634)',
  'feedback.ts:getFeedbackSummary': 'human triage dashboard (PROJ-634)',
  /*
   * Bootstrap seeds — called by GET /bootstrap in worker.ts to populate a new workspace's
   * defaults. Not operations a client invokes; they only run as part of provisioning.
   */
  'custom-fields.ts:seedDefaultCustomFields': 'bootstrap seed for a new workspace',
  'task-statuses.ts:seedDefaultTaskStatuses': 'bootstrap seed for a new workspace',
  'task-types.ts:seedDefaultTaskTypes': 'bootstrap seed for a new workspace',
  /*
   * OAuth consent (PROJ-656) — the browser-only half of the connector flow. An agent
   * is the *subject* of these, never the caller: it cannot decide who may connect it.
   */
  'oauth.ts:lookupConsentWorkspace': 'membership check for the human on the consent screen',
  'oauth.ts:listConnectorGrants': 'settings-only: a connector must not enumerate credentials',
  'oauth.ts:revokeConnectorGrant': 'settings-only: revoking a credential is a browser action',
  // Misc.
  'issue-lookup.ts:resolveIssueIdParam': 'URL param coercion, not an operation',
  'projects.ts:getProjectBySlug': 'slug routing for the browser; agents address projects by id',
  'projects.ts:listProjectsAcrossWorkspaces':
    "cross-workspace summary for the browser's project switcher; MCP is scoped to one workspace per endpoint",
  'wiki-export.ts:exportWiki': 'file download response, not a JSON operation',
  'workspace-brand.ts:uploadWorkspaceLogo': 'second half of the multipart logo-upload handshake',
  'workspace-brand.ts:deleteWorkspaceLogo': 'browser settings-UI action',
  'workspace-brand.ts:getWorkspaceLogoObject': 'streams bytes for the browser, no JSON operation',
}

/**
 * Tools whose name deliberately differs from snake_case(serviceFunction). The tool name
 * is the public contract and reads better; the service name is internal.
 */
const TOOL_NAME_ALIASES: Record<string, string> = {
  /*
   * PROJ-931: "get_issues" reads better as the public tool name than the derived
   * "get_issues_batch" — the service name spells out the implementation (batched), the
   * tool name is the public contract.
   */
  'issues.ts:getIssuesBatch': 'get_issues',
  'issue-links.ts:createLink': 'create_issue_link',
  'issue-links.ts:deleteLink': 'delete_issue_link',
  'issue-links.ts:listLinksForIssue': 'list_issue_links',
  'wiki-page-read.ts:readWikiPage': 'get_wiki_page',
  'wiki-page-read.ts:getWikiBacklinks': 'get_backlinks',
  'wiki-page-read.ts:listStaleWikiPages': 'list_stale_pages',
  'wiki.ts:purgeExpiredWikiPages': 'purge_wiki_trash',
  'wiki-page-read.ts:getWikiTree': 'wiki_tree',
  'workspaces.ts:getWorkspaceWithMembers': 'list_members',
  'workspaces.ts:initializeWorkspace': 'create_workspace',
}

const snakeCase = function snakeCase(name: string): string {
  return name.replaceAll(/(?<lowerOrDigit>[a-z0-9])(?<upper>[A-Z])/gu, '$<lowerOrDigit>_$<upper>').toLowerCase()
}

interface ServiceFn {
  /** `issues.ts:listIssues` — the key used by every exception map above. */
  key: string
  fn: string
  onMcp: boolean
  onRest: boolean
}

const hasToolMetadata = (tool: { description?: string; inputSchema?: { type?: string } }): boolean =>
  Boolean(tool.description?.trim()) && tool.inputSchema?.type === 'object'

const catalogToolNames = TOOL_DOMAINS.flatMap((domain) => domain.tools.map((tool) => tool.name))
const runtimeToolNames = coreMCPTools.map((tool) => tool.name)

// ---------------------------------------------------------------------------

const binaryFixtureOperations = function binaryFixtureOperations(
  method: 'GET' | 'POST',
  pathname: string,
): Set<string> {
  const policy = method === 'POST' ? `{ method: '${method}' }` : `'${method}'`
  const module = sourceModule(
    nodePath.join(SRC, 'routes', `parity-binary-${method}-${encodeURIComponent(pathname)}.ts`),
    `
        import { coreFileRequest } from '../http/core-files'
        import { workspaceRoute as register } from '../http/route'
        register(${policy}, '/surface', (ctx) => coreFileRequest(ctx, '${pathname}'))
      `,
  )
  return domainOperations(module, module.ast)
}
const expectedToolName = (serviceFunction: ServiceFn): string =>
  TOOL_NAME_ALIASES[serviceFunction.key] ?? snakeCase(serviceFunction.fn)

const toolOperations = new Map<string, Set<string>>()
const serviceFns: ServiceFn[] = []
const restIdentifiers = new Set<string>()
const mcpIdentifiers = new Set<string>()

const isRegisteredToolOperation = (key: string, tool: string): boolean =>
  catalogToolNames.includes(tool) && toolOperations.get(tool)?.has(key) === true

// oxlint-disable-next-line vitest/require-top-level-describe -- This file hook indexes Core handlers once for every parity suite, including when a single suite is selected.
beforeAll(() => {
  indexCoreMethods()
  indexDomainFunctions()

  const restOperations = serviceOperationsUsedIn(nodePath.join(SRC, 'routes'), nodePath.join(SRC, 'worker.ts'))
  const mcpOperations = serviceOperationsUsedIn(nodePath.join(SRC, 'mcp'))

  indexToolOperations(toolOperations)
  Iterable.forEach(restOperations, (key) => {
    restIdentifiers.add(key.split(':')[1])
  })
  Iterable.forEach(mcpOperations, (key) => {
    mcpIdentifiers.add(key.split(':')[1])
  })

  Iterable.forEach(exportedDomainFunctions.values(), ({ path, name: fn }) => {
    const key = `${nodePath.basename(path)}:${fn}`
    serviceFns.push({ key, fn, onMcp: mcpOperations.has(key), onRest: restOperations.has(key) })
  })
})

describe('covers MCP surface parity (PROJ-623): tracing', () => {
  test('traces qualified aliases and namespace facade calls to their actual Core commands', () => {
    const module = sourceModule(
      nodePath.join(SRC, 'routes', 'parity-alias-fixture.ts'),
      `
      import { getIssue as load } from '../services/issues'
      import * as wiki from '../services/wiki'
      import type { getProject } from '../services/projects'
      // import { getProject as load } from '../services/projects'
      const example = "getProject(ctx, 'project')"
      type Ignored = typeof getProject
      load(ctx, 'issue')
      wiki.getWikiPage(ctx, 'page')
    `,
    )
    expect([...domainOperations(module, module.ast)].toSorted()).toStrictEqual([
      'issue-read.ts:getIssue',
      'wiki-page-read.ts:readWikiPage',
    ])
  })

  test('indexes Effect generators through the imported factory and traces the registered Wiki read', () => {
    const module = sourceModule(
      nodePath.join(SRC, 'routes', 'parity-effect-fixture.ts'),
      `
        import { Effect as E } from 'effect'
        import { Effect as unrelated } from './unrelated'
        export const real = E.fn('real')(function* () { fetchVisiblePage() })
        export const lookalike = unrelated.fn('lookalike')(function* () { unregistered() })
      `,
    )
    const functions = fileIoCalls(module)
    expect(functions.get('real')).toStrictEqual(new Set(['fetchVisiblePage']))
    expect(functions.has('lookalike')).toBe(false)
    expect(toolOperations.get('get_wiki_page')).toStrictEqual(new Set(['wiki-page-read.ts:readWikiPage']))
  })

  test('checks a public command re-exported from a service query module on both surfaces', () => {
    const key = 'issue-lease-queries.ts:listIssueLeases'
    expect(toolOperations.get('list_issue_leases')).toStrictEqual(new Set([key]))
    expect(serviceFns).toContainEqual({ key, fn: 'listIssueLeases', onMcp: true, onRest: true })
  })

  test('follows facade reexports without conflating equal local function names', () => {
    const facade = sourceModule(
      nodePath.join(SRC, 'services', 'parity-reexport-fixture.ts'),
      `export { getProject as load } from './projects'`,
    )
    const module = sourceModule(
      nodePath.join(SRC, 'routes', 'parity-reexport-fixture.ts'),
      `
      import { getIssue as load } from '../services/issues'
      import { load as project } from '../services/parity-reexport-fixture'
      load(ctx, 'issue')
      project(ctx, 'project')
    `,
    )
    expect(facade.imports.get('load')?.name).toBe('getProject')
    expect([...domainOperations(module, module.ast)].toSorted()).toStrictEqual([
      'issue-read.ts:getIssue',
      'projects.ts:getProject',
    ])
  })

  test('fails closed for an unresolved native named operation', () => {
    const module = sourceModule(
      nodePath.join(SRC, 'routes', 'parity-missing-fixture.ts'),
      `client.apiMissingOperation(actor)`,
    )
    expect(() => domainOperations(module, module.ast)).toThrow('No concrete Core handler for apiMissingOperation')
  })

  test('traces only the selected native binary pathname and HTTP method', () => {
    expect([...binaryFixtureOperations('GET', '/files/attachment')]).toStrictEqual([
      'files.ts:getAttachmentForDownload',
    ])
    expect([...binaryFixtureOperations('GET', '/wiki-export')]).toStrictEqual(['wiki-export.ts:exportWiki'])
    expect([...binaryFixtureOperations('GET', '/unregistered')]).toStrictEqual([])
  })

  test('traces uploads to both writes without reaching download', () => {
    const upload = binaryFixtureOperations('POST', '/files')
    expect(upload.has('files.ts:uploadStoredAttachment')).toBe(true)
    expect(upload.has('files.ts:recordUpload')).toBe(true)
    expect(upload.has('files.ts:getAttachmentForDownload')).toBe(false)
  })
})

describe('covers MCP surface parity (PROJ-623): source discovery', () => {
  test('finds the source it is meant to be checking', () => {
    /*
     * Guard against the scanners silently matching nothing.
     */
    expect(serviceFns.length).toBeGreaterThan(150)
    expect(restIdentifiers.size).toBeGreaterThan(50)
    expect(mcpIdentifiers.size).toBeGreaterThan(50)
    expect(catalogToolNames.length).toBeGreaterThan(100)
  })

  test('sees the REST surface registered in worker.ts, not just routes/', () => {
    /*
     * PROJ-638: listProjectsAcrossWorkspaces is wired only by GET /api/projects in
     * worker.ts. When the scan covered routes/ alone it read as unwired, so the
     * internal-by-construction rule swallowed it and two MCP_ONLY entries wrongly
     * claimed no REST equivalent existed. Naming a specific worker.ts-only identifier
     * makes that regression fail here rather than resurface as a false parity gap.
     */
    expect(restIdentifiers.has('listProjectsAcrossWorkspaces')).toBe(true)
    expect(restIdentifiers.has('initializeWorkspace')).toBe(true)
  })

  test('traces concrete file I/O wrappers to metadata operations without creating binary MCP contracts', () => {
    expect.hasAssertions()
    const fileWrapperCalls = fileIoCalls(sourceModule(nodePath.join(COMMANDS, 'files.ts')))
    expect(fileWrapperCalls.get('uploadStoredAttachment')).toStrictEqual(
      new Set(['assertEntityWritable', 'assertUploadAllowed', 'recordUpload']),
    )
    expect(fileWrapperCalls.get('getStoredAttachment')).toStrictEqual(new Set(['getAttachmentForDownload']))
    expect(fileWrapperCalls.get('deleteStoredAttachment')).toStrictEqual(new Set(['deleteAttachment']))
    Iterable.forEach(
      ['assertUploadAllowed', 'recordUpload', 'getAttachmentForDownload', 'deleteAttachment'],
      (fn): void => {
        expect(restIdentifiers.has(fn)).toBe(true)
      },
    )
    expect(mcpIdentifiers.has('deleteAttachment')).toBe(true)
    expect(restIdentifiers.has('uploadStoredAttachment')).toBe(true)
    Iterable.forEach(['getStoredAttachment', 'deleteStoredAttachment'], (wrapper): void => {
      expect(restIdentifiers.has(wrapper)).toBe(false)
    })
    Iterable.forEach(FILE_IO_WRAPPERS, (wrapper): void => {
      expect(mcpIdentifiers.has(wrapper)).toBe(false)
    })
  })

  test('ignores comments, type references and unrelated function bodies when tracing wrapper calls', () => {
    const calls = fileIoCalls(
      sourceModule(
        nodePath.join(COMMANDS, 'parity-wrappers-fixture.ts'),
        `
      export async function deleteStoredAttachment(ctx: unknown, id: string): Promise<void> {
        // getAttachmentForDownload(ctx, id) is not a call.
        const label = 'recordUpload(ctx, id)'
        await deleteAttachment(ctx, { id })
      }
      function unrelated() { recordUpload() }
    `,
      ),
    )
    expect(calls.get('deleteStoredAttachment')).toStrictEqual(new Set(['deleteAttachment']))
  })

  test('has no service function name exported from two different files', () => {
    // Count only canonical domain exports, not the intentional same-named adapter facades.
    const byName = Map.groupBy(serviceFns, ({ fn }) => fn)
    const collisions = [...byName].filter(([, files]) => files.length > 1)
    expect(collisions).toStrictEqual([])
  })
})

describe('catalog vs runtime registry', () => {
  test('agrees on membership and order', () => {
    /*
     * Not two set comparisons: the arrays must be identical sequences. tools/list
     * returns the runtime order and the docs table renders the catalog order, so
     * reordering one without the other makes the docs lie about dispatch.
     */
    expect(runtimeToolNames).toStrictEqual(catalogToolNames)
  })

  test('resolves every runtime tool handler to an actual domain operation', () => {
    expect([...toolOperations.keys()].toSorted()).toStrictEqual([...runtimeToolNames].toSorted())
    expect([...toolOperations].filter(([, operations]) => operations.size === 0).map(([name]) => name)).toStrictEqual(
      [],
    )
  })

  test('has no duplicate tool names', () => {
    const dupes = [...Map.groupBy(runtimeToolNames, (name) => name)]
      .filter(([, occurrences]) => occurrences.length > 1)
      .map(([name]) => name)
    expect(dupes).toStrictEqual([])
  })

  test('classifies every tool into exactly one group', () => {
    expect.hasAssertions()
    const byTool = Map.groupBy(
      TOOL_DOMAINS.flatMap((domain) => domain.tools.map((tool) => ({ name: tool.name, group: domain.group }))),
      (entry) => entry.name,
    )
    const classifiedOnce = new Set([...byTool].filter(([, entries]) => entries.length === 1).map(([name]) => name))
    const unclassified = runtimeToolNames.filter((name) => !classifiedOnce.has(name))
    expect(unclassified).toStrictEqual([])
    Iterable.forEach(byTool.values(), (groups): void => {
      expect(['Coordination', 'Project data']).toContain(groups[0].group)
    })
  })

  test('gives every tool a description and an object inputSchema', () => {
    const bad = coreMCPTools.filter((tool) => !hasToolMetadata(tool)).map((tool) => tool.name)
    expect(bad).toStrictEqual([])
  })
})

describe('service functions vs both surfaces', () => {
  test('exposes every MCP-wired operation over REST too', () => {
    const gaps = serviceFns
      .filter((serviceFunction) => serviceFunction.onMcp)
      .filter((serviceFunction) => !serviceFunction.onRest)
      .filter((serviceFunction) => !(serviceFunction.key in MCP_ONLY))
      .map((serviceFunction) => serviceFunction.key)
    expect(gaps).toStrictEqual([])
  })

  test('exposes every REST-wired operation as an MCP tool too', () => {
    const gaps = serviceFns
      .filter((serviceFunction) => serviceFunction.onRest)
      .filter((serviceFunction) => !serviceFunction.onMcp)
      .filter((serviceFunction) => !(serviceFunction.key in REST_ONLY))
      .map((serviceFunction) => serviceFunction.key)
    expect(gaps).toStrictEqual([])
  })

  test("names every MCP-wired operation's tool after its service function", () => {
    const mismatched = serviceFns
      .filter((serviceFunction) => serviceFunction.onMcp)
      .map((serviceFunction) => ({ key: serviceFunction.key, expected: expectedToolName(serviceFunction) }))
      .filter(({ key, expected }) => !isRegisteredToolOperation(key, expected))
      .map(({ key, expected }) => `${key} -> ${expected}`)
    expect(mismatched).toStrictEqual([])
  })
})

describe('the exception lists stay honest', () => {
  test('names only service functions that still exist', () => {
    const keys = new Set(serviceFns.map((serviceFunction) => serviceFunction.key))
    const stale = [...Object.keys(MCP_ONLY), ...Object.keys(REST_ONLY), ...Object.keys(TOOL_NAME_ALIASES)].filter(
      (aliasKey) => !keys.has(aliasKey),
    )
    expect(stale).toStrictEqual([])
  })

  test('drops entries whose gap has been closed', () => {
    const byKey = new Map(serviceFns.map((serviceFunction) => [serviceFunction.key, serviceFunction]))
    const fixed = [
      ...Object.keys(MCP_ONLY).filter((key) => byKey.get(key)?.onRest === true),
      ...Object.keys(REST_ONLY).filter((key) => byKey.get(key)?.onMcp === true),
    ]
    expect(fixed).toStrictEqual([])
  })

  test('states a reason for every entry', () => {
    const empty = [...Object.entries(MCP_ONLY), ...Object.entries(REST_ONLY)]
      .filter(([, reason]) => reason.trim().length < 10)
      .map(([routeKey]) => routeKey)
    expect(empty).toStrictEqual([])
  })

  test('aliases only names that differ from the derived one', () => {
    const redundant = Object.entries(TOOL_NAME_ALIASES)
      .filter(([key, alias]) => snakeCase(key.split(':')[1]) === alias)
      .map(([routeKey]) => routeKey)
    expect(redundant).toStrictEqual([])
  })
})
