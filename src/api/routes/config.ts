import { Hono } from 'hono'

import { deploymentBrand } from '#contracts/deployment-brand.ts'
import { HTTP_OK } from '#contracts/http-status.ts'
import type { HonoEnv } from '#types'

export { deriveBrandMark } from '#contracts/deployment-brand.ts'

export const configRouter = new Hono<HonoEnv>()

configRouter.get('/brand', (httpContext) =>
  httpContext.json(deploymentBrand(httpContext.env), HTTP_OK, { 'Cache-Control': 'public, max-age=300' }),
)
