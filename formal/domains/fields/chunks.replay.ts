import { describe, expect, test } from 'vite-plus/test'

import { env } from '#api/test/fixture-api.ts'
import { authHeaders, seedIssueFixture } from '#api/test/helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from '#api/test/native-fetch.ts'
import { IdResponse, readNativeJson } from '#api/test/response-json.ts'

const count = 31
const nextIssueNumber = 2
const createdStatus = 201
const updatedStatus = 200
const internalError = 500
const values = Object.fromEntries(
  Array.from({ length: count }, (_unused, index) => [`field_${index}`, `After ${index}`]),
)
const setup = async (): ReturnType<typeof seedIssueFixture> => {
  const scenario = await seedIssueFixture({ role: 'owner', issueTitle: 'Original' })
  await env.DB.prepare(
    `WITH RECURSIVE nums(n) AS (SELECT 0 UNION ALL SELECT n+1 FROM nums WHERE n+1 < ?) INSERT INTO custom_field_definitions (id,workspace_id,key,label,type,created_at) SELECT ?||':'||n,?, 'field_'||n, 'Field '||n,'text',1 FROM nums`,
  )
    .bind(count, scenario.workspaceId, scenario.workspaceId)
    .run()
  await env.DB.prepare(
    `INSERT INTO custom_field_values (issue_id,field_id,value) SELECT ?,id,'Before' FROM custom_field_definitions WHERE workspace_id=?`,
  )
    .bind(scenario.issueId, scenario.workspaceId)
    .run()
  return scenario
}
type Fixture = Awaited<ReturnType<typeof setup>>
const send = async (scenario: Fixture, method: 'POST' | 'PATCH'): Promise<Response> => {
  const create = method === 'POST'
  const body = { title: 'Changed', customFields: values, ...(create ? { projectId: scenario.projectId } : undefined) }
  return fetchNativeApi(
    `http://localhost/api/issues${create ? '' : `/${scenario.issueId}`}`,
    requestOptionsWithBody(method, authHeaders(scenario.token, scenario.slug), JSON.stringify(body)),
  )
}
const installFault = async (): Promise<void> => {
  await env.DB.prepare(
    "CREATE TRIGGER field_last_fault BEFORE INSERT ON custom_field_values WHEN NEW.value='After 30' BEGIN SELECT RAISE(ABORT,'fixture second chunk unavailable'); END",
  ).run()
}
const fail = async (scenario: Fixture, method: 'POST' | 'PATCH'): Promise<void> => {
  await installFault()
  try {
    const response = await send(scenario, method)
    expect(response.status).toBe(internalError)
    const body = await response.text()
    expect(body).not.toContain('fixture second chunk unavailable')
    expect(body).not.toContain('SQLITE')
  } finally {
    await env.DB.prepare('DROP TRIGGER field_last_fault').run()
  }
}
const observe = async (scenario: Fixture): Promise<object> => {
  const { results: issues } = await env.DB.prepare('SELECT title,number FROM issues WHERE project_id=? ORDER BY number')
    .bind(scenario.projectId)
    .all()
  const { results: fields } = await env.DB.prepare(
    'SELECT v.field_id AS key,v.value,i.number FROM custom_field_values AS v JOIN issues AS i ON i.id=v.issue_id WHERE i.project_id=? ORDER BY i.number,v.field_id',
  )
    .bind(scenario.projectId)
    .all()
  return { issues, fields }
}
const readValues = async (id: string): Promise<object> => {
  const { results } = await env.DB.prepare(
    'SELECT d.key AS field_id,v.value FROM custom_field_values v JOIN custom_field_definitions d ON d.id=v.field_id WHERE v.issue_id=?',
  )
    .bind(id)
    .all<{ field_id: string; value: string }>()
  return Object.fromEntries(results.map(({ field_id, value }) => [field_id, value]))
}
describe('multi-statement typed field writes', () => {
  test('late field failure leaves all previous issue values and title intact; explicit new request succeeds', async () => {
    const scenario = await setup()
    const before = await observe(scenario)
    await fail(scenario, 'PATCH')
    await expect(observe(scenario)).resolves.toStrictEqual(before)
    const response = await send(scenario, 'PATCH')
    expect(response.status).toBe(updatedStatus)
    await expect(readValues(scenario.issueId)).resolves.toStrictEqual(values)
  })

  test('late field failure on issue creation does not retain an issue or consume the next project number', async () => {
    const scenario = await setup()
    const before = await observe(scenario)
    await fail(scenario, 'POST')
    await expect(observe(scenario)).resolves.toStrictEqual(before)
    const response = await send(scenario, 'POST')
    expect(response.status).toBe(createdStatus)
    const row = await readNativeJson(response, IdResponse)
    await expect(readValues(row.id)).resolves.toStrictEqual(values)
    await expect(env.DB.prepare('SELECT number FROM issues WHERE id=?').bind(row.id).first('number')).resolves.toBe(
      nextIssueNumber,
    )
  })
})
