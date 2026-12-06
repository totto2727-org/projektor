import { Effect, Layer, Predicate, Schema } from 'effect'
import type { Scope } from 'effect'
import type { Renderer } from 'effect/ui'
import { HtmlHydrate } from 'effect/ui/html'

import { enhanceIssueSearch } from './reviews/search.client.ts'

enhanceIssueSearch()

const decodeState = Schema.decodeEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))

type AdoptPage = (target: Element, state: Renderer.State) => Effect.Effect<void, unknown, Scope.Scope>

const pages = new Map<string, AdoptPage>([
  [
    'help',
    (target, state) =>
      Effect.gen(function* () {
        const { HelpPage } = yield* Effect.tryPromise(async () => import('./help-page.ts'))
        const root = yield* HtmlHydrate.hydrateEffect(HelpPage, HtmlHydrate.decodeProps(HelpPage, state), target, state)
        yield* root.adopted
      }),
  ],
  [
    'projects',
    (target, state) =>
      Effect.gen(function* () {
        const { ProjectCatalog } = yield* Effect.tryPromise(async () => import('./projects/catalog.ts'))
        const root = yield* HtmlHydrate.hydrateEffect(
          ProjectCatalog,
          HtmlHydrate.decodeProps(ProjectCatalog, state),
          target,
          state,
        )
        yield* root.adopted
      }),
  ],
])

const target = document.querySelector<HTMLElement>('#projektor-app')
const rawState = document.querySelector('#state')?.textContent
const page = document.body.dataset.projektorPage
const adopt = Predicate.isNotNullish(page) ? pages.get(page) : undefined

if (target && Predicate.isNotNullish(rawState) && adopt) {
  const hydrate = Effect.gen(function* () {
    const state = yield* decodeState(rawState)
    yield* adopt(target, state)
    target.dataset.projektorHydrated = ''
  }).pipe(
    Effect.matchEffect({
      onFailure: () => Effect.logWarning('Projektor could not hydrate this page. Native links and forms still work.'),
      onSuccess: () => Effect.void,
    }),
  )

  Layer.effectDiscard(hydrate).pipe(Layer.launch, Effect.runFork)
}
