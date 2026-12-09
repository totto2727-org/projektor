/**
 * MCP tool annotation hints (PROJ-887), per the MCP spec's tool annotations:
 * https://modelcontextprotocol.io/specification/2025-11-25/server/tools.
 * Every core tool in src/api/mcp/*.ts declares readOnlyHint and
 * openWorldHint (see mcp/annotations.ts).
 */
export interface MCPToolAnnotations {
  /** Human-readable title distinct from `name`. */
  title?: string
  /** True if the tool only reads data and never mutates state. */
  readOnlyHint?: boolean
  /** True if calling the tool may perform destructive/irreversible updates. */
  destructiveHint?: boolean
  /** True if repeated calls with the same arguments have no additional effect. */
  idempotentHint?: boolean
  /** True if the tool interacts with an "open world" of external entities. */
  openWorldHint?: boolean
}

/**
 * PROJ-889: how the caller authenticated, carried on every request context so usage
 * logging, per-operation scope checks and rate limits can key on the credential.
 *
 * - `access`: Cloudflare Access JWT (browser)      - `dev`: local dev bypass
 * - `public`: shared PUBLIC_READ_ONLY viewer        - `oauth`: OAuth grant (connector)
 * - `pk`: workspace API token (`pk_…`)             - `pat`: personal access token
 */
export type AuthMethod = 'oauth' | 'pk' | 'pat' | 'access' | 'dev' | 'public'

export interface AuthInfo {
  kind: 'human' | 'agent'
  method: AuthMethod
  /** Api_tokens.id for pk/pat, the grant id for oauth; absent for sessions. */
  credentialId?: string
  /** OAuth client id (grants created after PROJ-889 only). */
  clientId?: string
  /** Token/grant scopes; absent for sessions (governed by role only). */
  scopes?: string[]
}

export type Role = 'owner' | 'admin' | 'member' | 'viewer'
