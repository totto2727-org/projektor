/*
 * PROJ-884 (and PROJ-896's "ban tenant retargeting of ctx"): no MCP handler or service
 * may rebuild a ServiceCtx pointing at a different workspace. ctx.role and token
 * confinement describe the workspace the middleware resolved; swapping workspaceId
 * after the fact bypasses both (that is exactly how delete_workspace deleted other
 * tenants' workspaces). Runs in node because it reads source off disk.
 */

import { readdir, readFile } from 'node:fs/promises'
import nodePath from 'node:path'

import { describe, expect, test } from 'vite-plus/test'

const SRC = nodePath.join(import.meta.dirname, '..', '..')
const COMMANDS = nodePath.join(SRC, '..', 'services', 'commands')
const RETARGET = /\{\s*\.\.\.ctx\s*,\s*workspaceId\s*:/u

const tsFiles = async function tsFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir)
  return entries.filter((file) => file.endsWith('.ts')).map((file) => nodePath.join(dir, file))
}

describe('no ServiceCtx workspace retargeting', () => {
  test('covers API MCP handlers and shared commands never spread ctx with a new workspaceId', async () => {
    const files = [
      ...(await tsFiles(nodePath.join(SRC, 'mcp'))),
      ...(await tsFiles(COMMANDS)),
      ...(await tsFiles(nodePath.join(SRC, 'services'))),
    ]
    const sources = await Promise.all(files.map(async (file) => ({ file, text: await readFile(file, 'utf8') })))
    const offenders = sources.filter(({ text }) => RETARGET.test(text)).map(({ file }) => file)
    expect(offenders).toStrictEqual([])
  })
})
