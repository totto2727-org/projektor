/*
 * PROJ-884 (and PROJ-896's "ban tenant retargeting of ctx"): no MCP handler or service
 * may rebuild a ServiceCtx pointing at a different workspace. ctx.role and token
 * confinement describe the workspace the middleware resolved; swapping workspaceId
 * after the fact bypasses both (that is exactly how delete_workspace deleted other
 * tenants' workspaces). Runs in node because it reads source off disk.
 */

import nodePath from 'node:path'

import { describe, expect, test } from 'vite-plus/test'

import { readArchitectureSources } from './source-files.ts'

const SRC = nodePath.join(import.meta.dirname, '..', '..')
const COMMANDS = nodePath.join(SRC, '..', 'services', 'commands')
const RETARGET = /\{\s*\.\.\.ctx\s*,\s*workspaceId\s*:/u

describe('no ServiceCtx workspace retargeting', () => {
  test('covers API MCP handlers and shared commands never spread ctx with a new workspaceId', async () => {
    const sources = await readArchitectureSources(
      [nodePath.join(SRC, 'mcp'), COMMANDS, nodePath.join(SRC, 'services')],
      { includeDeclarations: true },
    )
    const offenders = sources.filter(({ text }) => RETARGET.test(text)).map(({ path }) => path)
    expect(offenders).toStrictEqual([])
  })
})
