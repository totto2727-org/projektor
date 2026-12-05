import { deployment } from '#worker-graph'

const projectRoot = new URL('../../', import.meta.url)

/**
 * Resolve the acceptance entrypoint against the same graph used to deploy the Worker.
 *
 * @param {'api' | 'core'} worker Backend loaded by the acceptance fixture.
 * @returns {Record<string, string>} Vite alias for the configured production module.
 */
export const productionEntrypointAlias = (worker: 'api' | 'core'): Record<string, string> => ({
  [`virtual:production-${worker}-entrypoint`]: new URL(deployment[worker].main, projectRoot).href,
})
