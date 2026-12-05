// @vitest-environment jsdom

import { Effect, Predicate } from 'effect'
import { HttpServerResponse } from 'effect/http'
import { assert, describe, expect, test } from 'vite-plus/test'

import { HTTP_BAD_REQUEST, HTTP_FORBIDDEN, HTTP_INTERNAL_SERVER_ERROR, HTTP_OK } from '#contracts/http-status.ts'
import { runTestEffect } from '#tests/run-effect.ts'
import { downloadFile } from '@/file-download.ts'
import { makeRequestServices, RequestServices } from '@/request.ts'

import { EDIT_ISSUE_PATH, HTTP_SEE_OTHER } from './contract.ts'
import { detailPath, fixture, formSubmission, parse } from './test-fixture.ts'

const fields = (page: Document): { title?: string; body?: string } => ({
  title: page.querySelector<HTMLInputElement>('#issue-edit-title')?.value,
  body: page.querySelector<HTMLTextAreaElement>('#issue-edit-description')?.value,
})

const original = { title: 'Original issue', body: '**Original description**' }

const coreWriteFailure =
  "CREATE TRIGGER reject_title_update BEFORE UPDATE OF title ON issues WHEN old.id = 'issue-a' BEGIN SELECT RAISE(ABORT, 'private persistence failure'); END"

describe('native issue content editing', () => {
  test('reopens escaped drafts on validation failure without accepting or echoing cross-origin requests', async () => {
    const { request } = fixture()
    const detail = await parse(await request(detailPath))
    const draft = { title: '   ', body: '**Unpublished draft**' }
    const submission = formSubmission(detail, EDIT_ISSUE_PATH, draft)
    const invalid = await request(EDIT_ISSUE_PATH, submission)
    const invalidPage = await parse(invalid)
    const foreign = await request(EDIT_ISSUE_PATH, { ...submission, headers: { origin: 'https://elsewhere.example' } })
    const unchanged = await parse(await request(detailPath))
    expect({
      validation: invalid.status,
      foreign: foreign.status,
      draft: fields(invalidPage),
      original: fields(unchanged),
      error: invalidPage.querySelector('[role="alert"]')?.textContent,
    }).toMatchObject({
      validation: HTTP_BAD_REQUEST,
      foreign: HTTP_FORBIDDEN,
      draft,
      original,
      error: 'Enter a title and keep the title and description within their length limits.',
    })
    await expect(foreign.text()).resolves.not.toContain(draft.body)
  })

  test('retains exact plain-text fields after a real Core write failure and can resubmit the restored form', async () => {
    const { request, sqlite } = fixture()
    const page = await parse(await request(detailPath))
    const draft = {
      title: '  Updated & <b>safe</b>  ',
      body: '\n**Preserved Markdown**\n\n</textarea><em>Plain draft</em>',
    }
    sqlite.exec(coreWriteFailure)
    const failure = await request(EDIT_ISSUE_PATH, formSubmission(page, EDIT_ISSUE_PATH, draft))
    const failurePage = await parse(failure)
    const unchanged = await parse(await request(detailPath))
    sqlite.exec('DROP TRIGGER reject_title_update')
    const retry = await request(EDIT_ISSUE_PATH, formSubmission(failurePage, EDIT_ISSUE_PATH, {}))
    const location = retry.headers.get('location')
    assert(Predicate.isString(location))
    const saved = await parse(await request(location))
    expect({
      failed: failure.status,
      cache: failure.headers.get('cache-control'),
      draft: fields(failurePage),
      original: fields(unchanged),
      injectedMarkup: failurePage.querySelector('main em'),
      alert: failurePage.querySelector('[role="alert"]')?.textContent,
    }).toStrictEqual({
      failed: HTTP_INTERNAL_SERVER_ERROR,
      cache: 'private, no-store',
      draft,
      original,
      // oxlint-disable-next-line unicorn/no-null -- The DOM query returns null for absent nodes.
      injectedMarkup: null,
      alert: 'Issue data is temporarily unavailable.',
    })
    expect({
      saved: retry.status,
      location,
      title: saved.querySelector('h1')?.textContent,
      description: saved.querySelector('.rendered-markdown strong')?.textContent,
      editValues: fields(saved),
    }).toMatchObject({
      saved: HTTP_SEE_OTHER,
      location: '/projects/A/issues/1/updated-b-safe-b?workspace=workspace',
      title: draft.title.trim(),
      description: 'Preserved Markdown',
      editValues: { title: draft.title.trim(), body: draft.body },
    })
  })

  test('clears a description via an explicit empty field and keeps archived issues read-only', async () => {
    const { request, sqlite } = fixture()
    const page = await parse(await request(detailPath))
    const form = formSubmission(page, EDIT_ISSUE_PATH, { body: '' })
    const success = await request(EDIT_ISSUE_PATH, form)
    const cleared = await parse(await request(detailPath))
    sqlite.exec("UPDATE projects SET archived_at = 20 WHERE id = 'project-a'")
    const archived = await request(EDIT_ISSUE_PATH, form)
    const archivedPage = await parse(await request(detailPath))
    expect({ saved: success.status, body: fields(cleared).body, archived: archived.status }).toMatchObject({
      saved: HTTP_SEE_OTHER,
      body: '',
      archived: HTTP_FORBIDDEN,
    })
    expect(cleared.querySelector('main')?.textContent).toContain('No description.')
    expect(archivedPage.querySelector(`form[action="${EDIT_ISSUE_PATH}"]`)).toBeNull()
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
    const detail = await parse(await request(detailPath))
    const section = detail.querySelector('section[aria-label="Issue attachments"]')
    const link = section?.querySelector('a[download]')
    const href = link?.getAttribute('href')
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
      external: section?.querySelector('a:not([download])')?.getAttribute('href'),
      label: link?.textContent,
      status: response.status,
      payload: await response.text(),
    }).toMatchObject({
      href: '/api/files/binary?workspace=workspace',
      external: 'https://example.test/reference',
      label: 'sample.txt',
      status: HTTP_OK,
      payload: 'test',
    })
    expect(section?.textContent).not.toContain('Hidden file')
    expect(section?.querySelector('span')?.textContent).toBe('Non-web attachment')
  })
})
