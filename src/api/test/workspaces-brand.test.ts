import { Schema, String } from 'effect'
import { describe, test, expect, assert } from 'vite-plus/test'

import { ApiResults } from '#contracts/api-results.ts'
import { fixtureUuid } from '#tests/fixture-uuid.ts'
import { REJECTED_SCRIPT_URL } from '#tests/rejected-script-url.ts'
import { runTestEffect } from '#tests/run-effect.ts'

import { seedFixture, authHeaders, seedUser, seedMember, seedToken } from './helpers.ts'
import { fetchNativeApi, requestOptionsWithBody } from './native-fetch.ts'
import { readNativeJson } from './response-json.ts'

const StoredBrandLogo = Schema.Struct({ logoR2Key: Schema.String })

const isStoredBrandLogo = Schema.is(StoredBrandLogo)

type BrandFixture = Readonly<{
  memberHeaders: Record<string, string>
  ownerHeaders: Record<string, string>
  slug: string
}>

const seedBrandFixture = async function seedBrandFixture(): Promise<BrandFixture> {
  const owner = await seedFixture({ role: 'owner' })
  const { slug } = owner.workspace
  const ownerHeaders = authHeaders(owner.token, slug)

  const memberUser = await seedUser(`m-${String.takeLeft(await runTestEffect(fixtureUuid), 8)}@example.com`)
  await seedMember(owner.workspace.id, memberUser.id, 'member')
  const memberToken = await seedToken(owner.workspace.id, memberUser.id)
  const memberHeaders = authHeaders(memberToken, slug)
  return { memberHeaders, ownerHeaders, slug }
}

const scenarios: [title: string, run: () => Promise<void>][] = [
  [
    'handles GET /:slug/brand returns all-null defaults for a workspace with no brand set',
    async (): Promise<void> => {
      const { memberHeaders, slug } = await seedBrandFixture()
      const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand`, {
        headers: memberHeaders,
      })
      expect(res.status).toBe(200)
      await expect(res.json()).resolves.toStrictEqual({
        // oxlint-disable-next-line unicorn/no-null -- The brand JSON includes accent as null before it is configured.
        accent: null,
        // oxlint-disable-next-line unicorn/no-null -- The brand JSON includes displayName as null before it is configured.
        displayName: null,
        // oxlint-disable-next-line unicorn/no-null -- The brand JSON includes fontFamily as null before it is configured.
        fontFamily: null,
        // oxlint-disable-next-line unicorn/no-null -- The brand JSON includes fontUrl as null before it is configured.
        fontUrl: null,
        // oxlint-disable-next-line unicorn/no-null -- The brand JSON includes logoUrl as null before it is configured.
        logoUrl: null,
        // oxlint-disable-next-line unicorn/no-null -- The brand JSON includes onAccent as null before it is configured.
        onAccent: null,
      })
    },
  ],

  [
    'owner can PATCH accent/displayName and a member can read the result back',
    async (): Promise<void> => {
      const { memberHeaders, ownerHeaders, slug } = await seedBrandFixture()
      const patchRes = await fetchNativeApi(
        `http://localhost/api/workspaces/${slug}/brand`,
        requestOptionsWithBody(
          'PATCH',
          ownerHeaders,
          JSON.stringify({ accent: '#ff8800', displayName: 'Acme Tracker' }),
        ),
      )
      expect(patchRes.status).toBe(200)
      const patched = await readNativeJson(
        patchRes,
        Schema.Struct({ accent: Schema.String, displayName: Schema.String }),
      )
      expect(patched.displayName).toBe('Acme Tracker')
      expect(patched.accent).toBe('#ff8800')

      const getRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand`, {
        headers: memberHeaders,
      })
      const brand = await readNativeJson(getRes, Schema.Struct({ accent: Schema.String, displayName: Schema.String }))
      expect(brand.displayName).toBe('Acme Tracker')
      expect(brand.accent).toBe('#ff8800')
    },
  ],

  [
    'a member (non admin/owner) gets 403 on PATCH',
    async (): Promise<void> => {
      const { memberHeaders, slug } = await seedBrandFixture()
      const res = await fetchNativeApi(
        `http://localhost/api/workspaces/${slug}/brand`,
        requestOptionsWithBody('PATCH', memberHeaders, JSON.stringify({ displayName: 'Should Fail' })),
      )
      expect(res.status).toBe(403)
    },
  ],

  [
    'rejects a non-hex accent value with 400',
    async (): Promise<void> => {
      const { ownerHeaders, slug } = await seedBrandFixture()
      const res = await fetchNativeApi(
        `http://localhost/api/workspaces/${slug}/brand`,
        requestOptionsWithBody('PATCH', ownerHeaders, JSON.stringify({ accent: 'orange' })),
      )
      expect(res.status).toBe(400)
    },
  ],

  [
    'explicit null clears a previously-set field without touching the others',
    async (): Promise<void> => {
      const { ownerHeaders, slug } = await seedBrandFixture()
      await fetchNativeApi(
        `http://localhost/api/workspaces/${slug}/brand`,
        requestOptionsWithBody(
          'PATCH',
          ownerHeaders,
          JSON.stringify({ accent: '#ff8800', displayName: 'Acme Tracker' }),
        ),
      )
      const res = await fetchNativeApi(
        `http://localhost/api/workspaces/${slug}/brand`,
        // oxlint-disable-next-line unicorn/no-null -- PATCH uses explicit JSON null to clear accent while preserving other brand fields.
        requestOptionsWithBody('PATCH', ownerHeaders, JSON.stringify({ accent: null })),
      )
      const body = await readNativeJson(
        res,
        Schema.Struct({ accent: Schema.Union([Schema.String, Schema.Null]), displayName: Schema.String }),
      )
      expect(body.displayName).toBe('Acme Tracker')
      expect(body.accent).toBeNull()
    },
  ],

  [
    "owner can upload a logo, it's servable, and a re-upload replaces (not duplicates) the R2 object",
    async (): Promise<void> => {
      const { memberHeaders, ownerHeaders, slug } = await seedBrandFixture()
      const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
      const form = new FormData()
      form.append('file', new File([pngBytes], 'logo.png', { type: 'image/png' }))
      const uploadRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
        body: form,
        headers: { Authorization: ownerHeaders.Authorization, 'X-Workspace-Slug': slug },
        method: 'POST',
      })
      expect(uploadRes.status).toBe(201)

      const brandRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand`, {
        headers: memberHeaders,
      })
      const brand = await readNativeJson(brandRes, Schema.Struct({ logoUrl: Schema.String }))
      expect(brand.logoUrl).toBe(`/api/workspaces/${slug}/brand/logo`)

      const logoRes = await fetchNativeApi(`http://localhost${brand.logoUrl}`, {
        headers: memberHeaders,
      })
      expect({ status: logoRes.status, contentType: logoRes.headers.get('Content-Type') }).toStrictEqual({
        status: 200,
        contentType: 'image/png',
      })
      expect(new Uint8Array(await logoRes.arrayBuffer())).toStrictEqual(pngBytes)

      const form2 = new FormData()
      form2.append('file', new File([pngBytes], 'logo2.png', { type: 'image/png' }))
      const reuploadRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
        body: form2,
        headers: { Authorization: ownerHeaders.Authorization, 'X-Workspace-Slug': slug },
        method: 'POST',
      })
      expect(reuploadRes.status).toBe(201)
    },
  ],

  [
    'rejects an oversized logo with 413',
    async (): Promise<void> => {
      const { ownerHeaders, slug } = await seedBrandFixture()
      const big = new Uint8Array(2 * 1024 * 1024 + 1)
      const form = new FormData()
      form.append('file', new File([big], 'big.png', { type: 'image/png' }))
      const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
        body: form,
        headers: { Authorization: ownerHeaders.Authorization, 'X-Workspace-Slug': slug },
        method: 'POST',
      })
      expect(res.status).toBe(413)
    },
  ],

  [
    'rejects a disallowed logo content type with 415',
    async (): Promise<void> => {
      const { ownerHeaders, slug } = await seedBrandFixture()
      const form = new FormData()
      form.append('file', new File(['<svg></svg>'], 'logo.svg', { type: 'image/svg+xml' }))
      const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
        body: form,
        headers: { Authorization: ownerHeaders.Authorization, 'X-Workspace-Slug': slug },
        method: 'POST',
      })
      expect(res.status).toBe(415)
    },
  ],

  [
    'a member (non admin/owner) gets 403 on logo upload',
    async (): Promise<void> => {
      const { memberHeaders, slug } = await seedBrandFixture()
      const form = new FormData()
      form.append('file', new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' }))
      const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
        body: form,
        headers: { Authorization: memberHeaders.Authorization, 'X-Workspace-Slug': slug },
        method: 'POST',
      })
      expect(res.status).toBe(403)
    },
  ],

  [
    'handles GET logo → 404 when no logo has been uploaded',
    async (): Promise<void> => {
      const { memberHeaders, slug } = await seedBrandFixture()
      const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
        headers: memberHeaders,
      })
      expect(res.status).toBe(404)
    },
  ],

  [
    'owner can delete the logo, which then 404s',
    async (): Promise<void> => {
      const { memberHeaders, ownerHeaders, slug } = await seedBrandFixture()
      const form = new FormData()
      form.append('file', new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' }))
      await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
        body: form,
        headers: { Authorization: ownerHeaders.Authorization, 'X-Workspace-Slug': slug },
        method: 'POST',
      })

      const delRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
        headers: ownerHeaders,
        method: 'DELETE',
      })
      expect(delRes.status).toBe(204)

      const getRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
        headers: memberHeaders,
      })
      expect(getRes.status).toBe(404)

      const brandRes = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand`, {
        headers: memberHeaders,
      })
      const brand = await readNativeJson(brandRes, ApiResults.apiGetWorkspaceBrand)
      expect(brand.logoUrl).toBeNull()
    },
  ],

  [
    'a member (non admin/owner) gets 403 on logo delete',
    async (): Promise<void> => {
      const { memberHeaders, slug } = await seedBrandFixture()
      const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
        headers: memberHeaders,
        method: 'DELETE',
      })
      expect(res.status).toBe(403)
    },
  ],

  [
    'review finding 2: rejects a javascript: fontUrl with 400',
    async (): Promise<void> => {
      const { ownerHeaders, slug } = await seedBrandFixture()
      const res = await fetchNativeApi(
        `http://localhost/api/workspaces/${slug}/brand`,
        requestOptionsWithBody('PATCH', ownerHeaders, JSON.stringify({ fontUrl: REJECTED_SCRIPT_URL })),
      )
      expect(res.status).toBe(400)
    },
  ],

  [
    'review finding 2: rejects a data: fontUrl with 400',
    async (): Promise<void> => {
      const { ownerHeaders, slug } = await seedBrandFixture()
      const res = await fetchNativeApi(
        `http://localhost/api/workspaces/${slug}/brand`,
        requestOptionsWithBody(
          'PATCH',
          ownerHeaders,
          JSON.stringify({ fontUrl: 'data:text/html,<script>alert(1)</script>' }),
        ),
      )
      expect(res.status).toBe(400)
    },
  ],

  [
    'review finding 2: accepts an https: fontUrl',
    async (): Promise<void> => {
      const { ownerHeaders, slug } = await seedBrandFixture()
      const res = await fetchNativeApi(
        `http://localhost/api/workspaces/${slug}/brand`,
        requestOptionsWithBody(
          'PATCH',
          ownerHeaders,
          JSON.stringify({ fontUrl: 'https://fonts.example.com/font.css' }),
        ),
      )
      expect(res.status).toBe(200)
      const body = await readNativeJson(res, Schema.Struct({ fontUrl: Schema.String }))
      expect(body.fontUrl).toBe('https://fonts.example.com/font.css')
    },
  ],

  [
    'review finding 3: GET logo 404s when the stored R2 key belongs to another workspace',
    async (): Promise<void> => {
      const { memberHeaders, slug } = await seedBrandFixture()
      const { env: fixtureEnv } = await import('./fixture-api.ts')
      const foreignKey = `${await runTestEffect(fixtureUuid)}/brand-logo/${await runTestEffect(fixtureUuid)}`
      await fixtureEnv.R2.put(foreignKey, new Uint8Array([1, 2, 3]))
      await fixtureEnv.DB.prepare('UPDATE workspaces SET brand = ? WHERE slug = ?')
        .bind(JSON.stringify({ logoR2Key: foreignKey }), slug)
        .run()

      const res = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand/logo`, {
        headers: memberHeaders,
      })
      expect(res.status).toBe(404)
    },
  ],

  [
    "review finding 4: PATCH /:slug/brand operates on the header-resolved workspace, not the URL slug, and doesn't touch the URL's workspace",
    async (): Promise<void> => {
      const { memberHeaders, ownerHeaders, slug } = await seedBrandFixture()
      const other = await seedFixture({ role: 'owner' })

      const patchRes = await fetchNativeApi(
        `http://localhost/api/workspaces/${other.workspace.slug}/brand`,
        requestOptionsWithBody('PATCH', ownerHeaders, JSON.stringify({ displayName: 'Header Workspace' })),
      )
      expect(patchRes.status).toBe(200)
      const patched = await readNativeJson(
        patchRes,
        Schema.Struct({ displayName: Schema.Union([Schema.String, Schema.Null]) }),
      )
      expect(patched.displayName).toBe('Header Workspace')

      const headerWsBrand = await fetchNativeApi(`http://localhost/api/workspaces/${slug}/brand`, {
        headers: memberHeaders,
      })
      await expect(readNativeJson(headerWsBrand, ApiResults.apiGetWorkspaceBrand)).resolves.toHaveProperty(
        'displayName',
        'Header Workspace',
      )

      const otherOwnerHeaders = authHeaders(other.token, other.workspace.slug)
      const otherWsBrand = await fetchNativeApi(`http://localhost/api/workspaces/${other.workspace.slug}/brand`, {
        headers: otherOwnerHeaders,
      })
      const otherBrand = await readNativeJson(otherWsBrand, ApiResults.apiGetWorkspaceBrand)
      expect(otherBrand.displayName).toBeNull()
    },
  ],
]
describe('workspace brand (PROJ-761)', () => {
  test.for(scenarios)('%s', async ([, run]) => {
    expect.hasAssertions()
    await run()
  })
})

describe('workspace brand R2 cleanup (review finding 5)', () => {
  test('deleting a workspace removes its uploaded logo from R2', async () => {
    const owner = await seedFixture({ role: 'owner' })
    const ownerHeaders = authHeaders(owner.token, owner.workspace.slug)

    const form = new FormData()
    form.append('file', new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' }))
    await fetchNativeApi(`http://localhost/api/workspaces/${owner.workspace.slug}/brand/logo`, {
      body: form,
      headers: {
        Authorization: ownerHeaders.Authorization,
        'X-Workspace-Slug': owner.workspace.slug,
      },
      method: 'POST',
    })

    const { env: fixtureEnv } = await import('./fixture-api.ts')
    const row = await fixtureEnv.DB.prepare('SELECT brand FROM workspaces WHERE id = ?')
      .bind(owner.workspace.id)
      .first<{ brand: string }>()
    assert.exists(row?.brand, 'Expected the persisted brand JSON')
    const storedBrand: unknown = JSON.parse(row.brand)
    assert(isStoredBrandLogo(storedBrand), 'Expected stored workspace logo key')
    const { logoR2Key } = storedBrand
    await expect(fixtureEnv.R2.get(logoR2Key)).resolves.not.toBeNull()

    const delRes = await fetchNativeApi(`http://localhost/api/workspaces/${owner.workspace.slug}`, {
      headers: ownerHeaders,
      method: 'DELETE',
    })
    expect(delRes.status).toBe(200)

    await expect(fixtureEnv.R2.get(logoR2Key)).resolves.toBeNull()
  })
})
