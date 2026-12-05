import type { ApiEnv, Env as CoreFixtureEnv } from '#types'

type ProjektorEnv = CoreFixtureEnv & Pick<ApiEnv, 'CORE'>

// Describe the bindings used by the native test API Worker.
declare global {
  namespace Cloudflare {
    // oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type -- The platform merges this interface with Cloudflare.Env to expose the test Worker bindings.
    interface Env extends ProjektorEnv {}
  }
}
