import type { CoreEnvironment } from '#core/environment.ts'

import { NativeFixtureCore, sessionEnvironment } from './native-fixture-core.ts'

export type {
  FixtureConfiguration,
  FixtureLimiterMode,
  FixtureObservations,
  FixtureQuery,
  FixtureStatement,
} from './native-fixture-core.ts'

// oxlint-disable-next-line import/no-default-export -- Workerd loads the native test Core service class from the default export.
export { NativeFixtureCore as default } from './native-fixture-core.ts'

/** Same official bridge and handlers, with invocation-local fixture settings. */
export class Session extends NativeFixtureCore {
  public constructor(context: ExecutionContext, env: CoreEnvironment) {
    super(context, sessionEnvironment(context.props, env))
  }
}
