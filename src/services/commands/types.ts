import type { AuthInfo, Role } from '#types'

/**
 * Transport-independent Core command context shared by REST, MCP, and Web operations.
 */
export interface ServiceCtx {
  db: D1Database
  kv: KVNamespace
  r2: R2Bucket
  workspaceId: string
  userId: string
  role?: Role
  // PROJ-328: which auth path authenticated this request ("human" = Cloudflare Access
  // JWT / dev bypass, "agent" = Bearer API token or OAuth grant).
  authKind?: 'human' | 'agent'
  auth?: AuthInfo
  workspaceHub?: DurableObjectNamespace
  waitUntil?: (promise: Promise<unknown>) => void
  // PROJ-928: parsed, narrowly-typed config tunables a service may need — never the raw worker env.
  config?: {
    fileClaimTtlSeconds?: number
  }
}
