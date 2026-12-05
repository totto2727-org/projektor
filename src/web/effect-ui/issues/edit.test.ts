import { Effect, Predicate } from 'effect'
import { HttpServerResponse } from 'effect/http'
import { assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_INTERNAL_SERVER_ERROR, HTTP_OK } from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { downloadFile } from '@/file-download.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'

import { EDIT_ISSUE_PATH, HTTP_SEE_OTHER } from './contract.ts'
import { detailPath, fixture, formMarkup, formPost, issueIdentity, sectionMarkup, readPage } from './test-fixture.ts'

const expectEditFields = (html: string, fields: { title: string; body: string }): void => {
  const form = formMarkup(html, EDIT_ISSUE_PATH)
  expect(
    /<input\b[^>]* id="issue-edit-title" name="title"[^>]* value="(?<value>[^"]*)"/u.exec(form)?.groups?.value,
  ).toBe(fields.title)
  expect(
    /<textarea\b[^>]* id="issue-edit-description" name="body"[^>]*>(?<value>.*?)<\/textarea>/su.exec(form)?.groups
      ?.value,
  ).toBe(fields.body)
}

const original = { title: 'Original issue', body: '**Original description**' }
const escapedBody = '\n\n**Preserved Markdown**\n\n&lt;/textarea&gt;&lt;em&gt;Plain draft&lt;/em&gt;'

const coreWriteFailure =
  "CREATE TRIGGER reject_title_update BEFORE UPDATE OF title ON issues WHEN old.id = 'issue-a' BEGIN SELECT RAISE(ABORT, 'private persistence failure'); END"

describe('native issue content editing', () => {
  test('reopens escaped drafts on validation failure without accepting or echoing cross-origin requests', async () => {
    const { request } = fixture()
    const detail = await readPage(request(detailPath))
    const draft = { title: '   ', body: '**Unpublished draft**' }
    const submission = formPost(detail, EDIT_ISSUE_PATH, { identity: issueIdentity, fields: draft })
    const invalid = await request(EDIT_ISSUE_PATH, submission)
    const invalidPage = await invalid.text()
    const foreign = await request(EDIT_ISSUE_PATH, { ...submission, headers: { origin: 'https://elsewhere.example' } })
    const unchanged = await readPage(request(detailPath))
    expect({
      validation: invalid.status,
      foreign: foreign.status,
    }).toMatchObject({
      validation: HTTP_BAD_REQUEST,
      foreign: HTTP_FORBIDDEN,
    })
    expectEditFields(invalidPage, draft)
    expectEditFields(unchanged, original)
    expect(invalidPage).toContain(
      'role="alert">Enter a title and keep the title and description within their length limits.</p>',
    )
    await expect(foreign.text()).resolves.not.toContain(draft.body)
  })

  test('retains exact plain-text fields after a real Core write failure and can resubmit the restored form', async () => {
    const { request, sqlite } = fixture()
    const page = await readPage(request(detailPath))
    const draft = {
      title: '  Updated & <b>safe</b>  ',
      body: '\n**Preserved Markdown**\n\n</textarea><em>Plain draft</em>',
    }
    sqlite.exec(coreWriteFailure)
    const failure = await request(
      EDIT_ISSUE_PATH,
      formPost(page, EDIT_ISSUE_PATH, { identity: issueIdentity, fields: draft }),
    )
    const failurePage = await failure.text()
    const unchanged = await readPage(request(detailPath))
    sqlite.exec('DROP TRIGGER reject_title_update')
    expectEditFields(failurePage, { title: '  Updated &amp; &lt;b&gt;safe&lt;/b&gt;  ', body: escapedBody })
    expectEditFields(unchanged, original)
    expect({
      injectedMarkup: /<em\b/u.test(failurePage),
      safeMessage: failurePage.includes('role="alert">Issue data is temporarily unavailable.</p>'),
    }).toStrictEqual({ injectedMarkup: false, safeMessage: true })
    const retry = await request(
      EDIT_ISSUE_PATH,
      formPost(failurePage, EDIT_ISSUE_PATH, { identity: issueIdentity, fields: draft }),
    )
    const location = retry.headers.get('location')
    assert(Predicate.isString(location))
    const saved = await readPage(request(location))
    expect({
      failed: failure.status,
      cache: failure.headers.get('cache-control'),
      saved: retry.status,
      location,
    }).toStrictEqual({
      failed: HTTP_INTERNAL_SERVER_ERROR,
      cache: 'private, no-store',
      saved: HTTP_SEE_OTHER,
      location: '/projects/A/issues/1/updated-b-safe-b?workspace=workspace',
    })
    expect(saved).toMatch(/<h1\b[^>]*>Updated &amp; &lt;b&gt;safe&lt;\/b&gt;<\/h1>/u)
    expect(saved).toContain('<strong>Preserved Markdown</strong>')
    expectEditFields(saved, { title: 'Updated &amp; &lt;b&gt;safe&lt;/b&gt;', body: escapedBody })
  })

  test('clears a description via an explicit empty field and keeps archived issues read-only', async () => {
    const { request, sqlite } = fixture()
    const page = await readPage(request(detailPath))
    expectEditFields(page, original)
    const form = formPost(page, EDIT_ISSUE_PATH, {
      identity: issueIdentity,
      fields: { title: original.title, body: '' },
    })
    const success = await request(EDIT_ISSUE_PATH, form)
    const cleared = await readPage(request(detailPath))
    sqlite.exec("UPDATE projects SET archived_at = 20 WHERE id = 'project-a'")
    const archived = await request(EDIT_ISSUE_PATH, form)
    const archivedPage = await readPage(request(detailPath))
    expect({ saved: success.status, archived: archived.status }).toMatchObject({
      saved: HTTP_SEE_OTHER,
      archived: HTTP_FORBIDDEN,
    })
    expectEditFields(cleared, { title: original.title, body: '' })
    expect(cleared).toContain('No description.')
    expect(archivedPage).not.toContain(`action="${EDIT_ISSUE_PATH}"`)
  })
})

describe('native issue attachment list', () => {
  test('renders only authorized attachments and serves the linked file via the protected binary boundary', async () => {
    const { request, sqlite, env } = fixture()
    sqlite.exec(`
      INSERT INTO attachments (id,workspace_id,kind,r2_key,filename,content_type,size,url,entity_type,entity_id,created_by_id,created_at) VALUES
        ('binary','workspace-a','file','workspace-a/file','sample.txt','text/plain',4,NULL,'issue','issue-a','user-a',2),
        ('hidden-file','workspace-a','url','','Hidden file','','0','https://example.test/hidden','issue','hidden-issue','user-a',3),
        ('non-web','workspace-a','url','','Non-web attachment','','0','mailto:user@example.test','issue','issue-a','user-a',4);
    `)
    await env.R2.put('workspace-a/file', 'test', { httpMetadata: { contentType: 'text/plain' } })
    const detail = await readPage(request(detailPath))
    const section = sectionMarkup(detail, 'aria-label="Issue attachments"')
    const href = /<a\b[^>]* href="(?<value>[^"]+)" download>sample\.txt<\/a>/u.exec(section)?.groups?.value
    assert(Predicate.isString(href))
    const fileRequest = new Request(new URL(href, 'https://projektor.example'))
    const services = await runTestEffect(makeRequestServices(fileRequest, env))
    const response = await runTestEffect(
      downloadFile(fileRequest).pipe(
        Effect.provideService(RequestServices, services),
        Effect.map(HttpServerResponse.toWeb),
      ),
    )
    expect({
      href,
      status: response.status,
      payload: await response.text(),
    }).toMatchObject({
      href: '/api/files/binary?workspace=workspace',
      status: HTTP_OK,
      payload: 'test',
    })
    expect(section).toMatch(/<a\b[^>]* href="https:\/\/example\.test\/reference">Reference<\/a>/u)
    expect(section).not.toContain('Hidden file')
    expect(section).toMatch(/<span\b[^>]*>Non-web attachment<\/span>/u)
  })
})
