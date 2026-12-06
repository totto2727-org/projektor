import { HtmlServer } from 'effect/ui/html'

import type { RenderedMarkdown } from '@/components/markdown/render.ts'

import { SHARE_BODY_ID } from './share-page.ts'

const STYLES = `
@font-face { font-family: 'Projektor Mono'; src: url('/fonts/MonaspaceNeon-Variable.woff2') format('woff2'); font-weight: 400 700; font-display: swap; }
:root { color-scheme: light dark; --share-bg: #fff; --share-surface: #f8fafc; --share-text: #172033; --share-muted: #475569; --share-border: #d7dde7; --share-link: #214cb6; }
@media (prefers-color-scheme: dark) { :root { --share-bg: #161922; --share-surface: #212635; --share-text: #f1f5f9; --share-muted: #bac5d8; --share-border: #394258; --share-link: #a4bcff; } }
* { box-sizing: border-box; }
body { margin: 0; color: var(--share-text); background: var(--share-bg); font: 1rem/1.55 'Projektor Mono', ui-monospace, monospace; }
.share-page { max-width: 48rem; margin-inline: auto; padding: clamp(1rem, 4vw, 2rem); overflow-wrap: anywhere; }
.share-notice, .share-meta { display: flex; align-items: center; flex-wrap: wrap; gap: .5rem 1rem; color: var(--share-muted); font-size: .875rem; }
.share-notice { justify-content: space-between; margin-block-end: 1.75rem; padding: .75rem 1rem; border: 1px solid var(--share-border); border-radius: .5rem; background: var(--share-surface); }
.share-notice a { color: var(--share-on-accent, var(--share-link)); background: var(--share-accent, transparent); border-radius: .25rem; padding-inline: .25rem; text-underline-offset: .2em; }
a { color: var(--share-link); text-underline-offset: .15em; }
a:focus-visible { outline: 2px solid var(--share-link); outline-offset: 3px; }
h1 { margin-block: .5rem; line-height: 1.25; font-size: clamp(1.4rem, 4vw, 1.75rem); }
.badge { display: inline-flex; border: 1px solid var(--share-border); background: var(--share-surface); color: var(--share-text); border-radius: .35rem; padding: .1rem .45rem; }
.badge[data-priority='urgent'], .badge[data-priority='high'] { font-weight: 700; }
#${SHARE_BODY_ID}, .share-empty, .share-fields { margin-block-start: 1.5rem; }
#${SHARE_BODY_ID} { max-inline-size: 100%; overflow-x: auto; }
.share-empty, .share-problem p { color: var(--share-muted); }
.share-fields { border-block-start: 1px solid var(--share-border); padding-block-start: 1rem; }
.share-fields h2 { margin: 0; font-size: 1rem; }
.share-fields dl > div { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 2fr); gap: .75rem; margin-block: .35rem; }
.share-fields dt { color: var(--share-muted); }
.share-fields dd { margin: 0; }
.share-problem { text-align: center; }
#${SHARE_BODY_ID} :is(pre, blockquote) { background: var(--share-surface); border-radius: .35rem; padding: .75rem; }
#${SHARE_BODY_ID} :is(pre, .table-scroll) { overflow-x: auto; }
#${SHARE_BODY_ID} table { width: 100%; border-collapse: collapse; }
#${SHARE_BODY_ID} :is(td, th) { text-align: start; padding: .375rem .5rem; border-block-end: 1px solid var(--share-border); }
#${SHARE_BODY_ID} :is(img, svg) { max-width: 100%; height: auto; }
`

const TEMPLATE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${STYLES}</style></head><body><!--app-html--></body></html>`
const EMPTY_BODY = `<div id="${SHARE_BODY_ID}"></div>`

/**
 * Fill the static description slot with the output of the application's Comark sanitizer.
 * @param {HtmlServer.Rendered<unknown>} rendered The read-only Effect UI page.
 * @param {RenderedMarkdown} [body] The sanitized user-authored Markdown, never raw input.
 * @returns {string | undefined} The document or a missing slot when a description cannot be safely placed.
 */
export const shareDocument = (rendered: HtmlServer.Rendered<unknown>, body?: RenderedMarkdown): string | undefined => {
  if (body) {
    if (!rendered.html.includes(EMPTY_BODY)) {
      return undefined
    }
    const html = rendered.html.replace(EMPTY_BODY, () => `<div id="${SHARE_BODY_ID}">${body.html}</div>`)
    return HtmlServer.document(TEMPLATE, { ...rendered, html })
  }
  return HtmlServer.document(TEMPLATE, rendered)
}
