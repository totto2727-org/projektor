import * as CacheControl from '@totto2727/effect-http/cacheControl'
import { Effect, Layer, Schema } from 'effect'
import { HttpServer, HttpServerResponse } from 'effect/http'
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from 'effect/http-api'

import { ApiRequest } from '#api/http/request.ts'
import { DeploymentBrand, deploymentBrand } from '#contracts/deployment-brand.ts'

export { deriveBrandMark } from '#contracts/deployment-brand.ts'

const Health = Schema.Struct({ ok: Schema.Literal(true) })
const encodeDeploymentBrand = Schema.encodeEffect(DeploymentBrand)

export const PublicApi = HttpApi.make('Projektor').add(
  HttpApiGroup.make('status').add(
    HttpApiEndpoint.get('health', '/health', { success: Health }),
    HttpApiEndpoint.get('apiHealth', '/api/health', { success: Health }),
    HttpApiEndpoint.get('brand', '/api/config/brand', { success: DeploymentBrand }),
  ),
)

const StatusHandlers = HttpApiBuilder.group(PublicApi, 'status', (handlers) =>
  handlers
    .handle('health', () => Effect.succeed({ ok: true }))
    .handle('apiHealth', () => Effect.succeed({ ok: true }))
    .handleRaw('brand', () =>
      ApiRequest.pipe(
        Effect.flatMap(({ env }) => encodeDeploymentBrand(deploymentBrand(env))),
        Effect.map((brand) =>
          HttpServerResponse.jsonUnsafe(brand, {
            headers: { 'Cache-Control': CacheControl.format({ public: true, maxAge: 300 }) },
          }),
        ),
        Effect.orDie,
      ),
    ),
)

export const StatusRoutes = HttpApiBuilder.layer(PublicApi).pipe(
  Layer.provide([StatusHandlers, HttpServer.layerServices]),
)
