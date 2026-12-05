/// <reference types="effect/ui/html/HtmlServerViteDocument" />

import { document } from 'virtual:effect/ui/document'

import { helpRoutes } from './help-routes.ts'

// The official Vite SSR target also runs in Node. Private and per-request routes only run in Workerd.
export const prerender = []

// oxlint-disable-next-line import/no-default-export -- Effect UI Vite reads the server route layer from the default export.
export default helpRoutes(document)
