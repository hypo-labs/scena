import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Brand } from '../src/ui/brand-model'
import { withBoard } from './canvas-fixture'

const instance = { name: 'Instance Studio', light: { action: '#164778', onAction: '#ffffff' }, dark: { action: '#a4d6ff', onAction: '#102135' } }
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGP4z8AAQv8BD/kD/YURmXYAAAAASUVORK5CYII='
function brand(name: string, monogram: string, light: string, dark: string, mark: string | null = null): Brand {
  return {
    name, monogram, mark,
    monogramIcon: 'data:image/svg+xml;base64,' + Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><text y="22">${monogram}</text></svg>`).toString('base64'),
    light: { action: light, onAction: '#ffffff', actionText: light, hover: light, pressed: light },
    dark: { action: dark, onAction: '#102135', actionText: dark, hover: dark, pressed: dark },
  }
}
const north = brand('North tenant', 'NT', '#683050', '#ffbbed', 'data:image/png;base64,' + png)
const cedar = brand('Cedar tenant', 'CT', '#245c35', '#a4e5b5')
const providers = [{ id: 'fixture', label: 'Example identity provider', login_url: '/auth/login/fixture' }]
const session = { authenticated: true, providers, user: { id: 'account', name: 'Reviewer', email: null }, csrf_token: 'fixture-csrf' }
function ticketed(preview: string) {
  const url = new URL(preview)
  url.searchParams.set('ticket', 'a'.repeat(64))
  return url.href
}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

async function authenticatedShell(page: Page, origin: string) {
  await page.context().grantPermissions(['local-network-access'], { origin })
  await page.route(url => url.origin === origin && (url.pathname === '/' || /^\/(boards|reviews)\/[a-f0-9-]+$/.test(url.pathname)), async route => {
    const response = await route.fetch()
    const body = (await response.text()).replace('name="scena-access" content="hosted"', 'name="scena-access" content="authenticated"')
    await route.fulfill({ response, body })
  })
}

async function expectAction(page: Page, action: string) {
  await expect.poll(() => page.locator('html').evaluate(el => getComputedStyle(el).getPropertyValue('--margin-action').trim())).toBe(action)
}

async function expectBrand(page: Page, title: string, selected: Brand, mode: 'light' | 'dark' = 'light') {
  await expect(page).toHaveTitle(`${title} · ${selected.name}`)
  await expectAction(page, selected[mode].action)
  await expect(page.locator('link[rel="icon"]')).toHaveCount(1)
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', selected.mark ?? selected.monogramIcon)
}

async function expectInstanceBrand(page: Page, mode: 'light' | 'dark') {
  await expectAction(page, instance[mode].action)
  const metadata = await page.locator('meta[name="scena-brand"]').getAttribute('content')
  const selected = JSON.parse(metadata!) as Brand
  await expect(page.locator('link[rel="icon"]')).toHaveCount(1)
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', selected.mark ?? selected.monogramIcon)
}

// Use the real hosted shell, previews and board snapshots. The authenticated
// HTTP responses are intercepted so the browser tests can control their order.
// Server-side grant and organization selection are exercised in the Rust tests.
test('restores instance branding on review revocation and logout despite a late read', async ({ page, request }) => {
  const dir = mkdtempSync(join(tmpdir(), 'scena-org-brand-'))
  const config = join(dir, 'brand.json')
  const org = '4f8b362d-89a1-4bf7-b14e-bba91f4b3dcd'
  writeFileSync(config, JSON.stringify({ version: 1, default: instance,
    organizations: { [org]: { ...instance, name: 'Private tenant' } },
  }))
  try {
    await withBoard(request, async origin => {
      const shell = await (await request.get(origin)).text()
      expect(shell).toContain('Instance Studio')
      expect(shell).not.toContain('Private tenant')
      expect(shell).not.toContain(org)
      const created = await request.post(origin + '/api/publish', { data: { title: 'Client review', html: '<!doctype html><h1>Client artifact</h1>' } })
      expect(created.ok()).toBe(true)
      const { review_id: id } = await created.json()
      const path = origin + '/api/reviews/' + id
      const revoke = deferred(), late = deferred(), lateStarted = deferred(), lateFinished = deferred()
      let holdRead = false, denied = false, signedIn = true
      await authenticatedShell(page, origin)
      await page.route(origin + '/api/auth/session', route => route.fulfill({ json: signedIn ? session : { authenticated: false, providers } }))
      await page.route(origin + '/api/auth/logout', route => {
        signedIn = false
        return route.fulfill({ status: 204 })
      })
      await page.route(path + '/access/request', route => route.fulfill({ json: { status: denied ? 'revoked' : 'approved' } }))
      await page.route(path + '/events', async route => {
        await revoke.promise
        await route.fulfill({ contentType: 'text/event-stream', body: 'event: revoked\ndata: refresh\n\n' }).catch(() => {})
      })
      await page.route(path, async route => {
        if (denied) return route.fulfill({ status: 404 })
        const response = await route.fetch()
        const snapshot = await response.json()
        const json = { ...snapshot, brand: north, role: 'editor', capabilities: { comment: true, edit: true, manage_access: true }, preview: ticketed(snapshot.preview) }
        if (holdRead) {
          holdRead = false
          lateStarted.resolve()
          await late.promise
          await route.fulfill({ response, json }).catch(() => {})
          lateFinished.resolve()
        } else await route.fulfill({ response, json })
      })
      try {
        await page.emulateMedia({ colorScheme: 'light' })
        await page.goto(origin + '/reviews/' + id)
        await expectBrand(page, 'Client review', north)
        await expect(page.frameLocator('iframe').getByRole('heading', { name: 'Client artifact' })).toBeVisible()
        await page.getByRole('button', { name: 'Expand review controls' }).click()
        await expect(page.getByRole('link', { name: 'All artifacts' }).locator('img')).toHaveAttribute('src', north.mark!)
        await page.getByRole('button', { name: 'Preview options' }).click()
        await expect(page.getByRole('img', { name: north.name })).toBeVisible()
        await page.getByRole('menuitemradio', { name: 'Dark' }).click()
        await expectBrand(page, 'Client review', north, 'dark')
        holdRead = true
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
        await lateStarted.promise
        denied = true
        revoke.resolve()
        await expect(page.getByRole('heading', { name: 'Access removed' })).toBeVisible()
        await expect(page).toHaveTitle(instance.name)
        await expectInstanceBrand(page, 'dark')
        await expect(page.getByRole('img', { name: instance.name })).toBeVisible()
        late.resolve()
        await lateFinished.promise
        await expect(page.getByRole('heading', { name: 'Access removed' })).toBeVisible()
        await expectAction(page, instance.dark.action)

        // A new authorized read restores the resource brand. Reload opens a
        // fresh event stream and discards the prior revocation fixture.
        denied = false
        await page.unroute(path + '/events')
        await page.reload()
        await expectBrand(page, 'Client review', north, 'dark')
        await page.getByRole('button', { name: 'Expand review controls' }).click()
        await page.getByRole('button', { name: 'Preview options' }).click()
        await page.getByRole('menuitem', { name: 'Sign out' }).click()
        await expect(page.getByRole('link', { name: 'Continue with Example identity provider' })).toBeVisible()
        await expect(page).toHaveTitle(instance.name)
        await expectInstanceBrand(page, 'dark')
        await expect(page.getByRole('img', { name: instance.name })).toBeVisible()
        expect(await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)]))).not.toContain(north.name)
      } finally {
        revoke.resolve()
        late.resolve()
      }
    }, config)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('canvas presentation keeps its board brand and nested navigation ignores late prior reads', async ({ page, request }) => {
  const dir = mkdtempSync(join(tmpdir(), 'scena-org-canvas-'))
  const config = join(dir, 'brand.json')
  writeFileSync(config, JSON.stringify({ version: 1, default: instance }))
  try {
    await withBoard(request, async (origin, board) => {
      const review = async (title: string, selected: Brand) => {
        const created = await request.post(origin + '/api/publish', { data: { title, html: `<!doctype html><style>body{background:#44aa66}</style><h1>${title}</h1>` } })
        expect(created.ok()).toBe(true)
        const { review_id: id } = await created.json()
        const path = origin + '/api/reviews/' + id
        const raw = await (await request.get(path)).json()
        await page.route(url => url.origin === origin && url.pathname === '/api/reviews/' + id, route => route.fulfill({ json: {
          ...raw, brand: selected, role: 'editor', capabilities: { comment: true, edit: true, manage_access: true }, preview: raw.preview.split('?')[0],
        } }))
        await page.route(path + '/preview-ticket', route => route.fulfill({ json: { url: ticketed(raw.preview) } }))
        return id
      }
      const first = await review('First card', brand('Elm tenant', 'ET', '#164778', '#a4d6ff')), second = await review('Second card', cedar)
      const childCreated = await request.post(origin + '/api/boards', { data: { title: 'Nested canvas' } })
      expect(childCreated.ok()).toBe(true)
      const { id: child } = await childCreated.json()
      const parentApi = origin + '/api/boards/' + board.id
      const childApi = origin + '/api/boards/' + child
      expect((await request.post(parentApi, { data: { version: board.version, put: [
        { id: 'first', kind: 'artifact', review: first, x: 0, y: 0, w: 360, h: 240 },
        { id: 'second', kind: 'artifact', review: second, x: 420, y: 0, w: 360, h: 240 },
        { id: 'connection', kind: 'connection', from: 'first', to: 'second', x: 0, y: 0, w: 20, h: 20 },
        { id: 'nested', kind: 'canvas', board: child, x: 0, y: 320, w: 360, h: 240 },
      ] } })).ok()).toBe(true)
      const late = deferred(), lateStarted = deferred(), lateFinished = deferred(), childRead = deferred()
      const denialStarted = deferred(), releaseDenial = deferred(), laterReads = deferred()
      let holdParent = false, denied = false, denying = false
      await authenticatedShell(page, origin)
      await page.route(origin + '/api/auth/session', route => route.fulfill({ json: session }))
      const respondBoard = async (route: Route, selected: Brand) => {
        const response = await route.fetch()
        const json = { ...await response.json(), brand: selected }
        if (selected === north && holdParent) {
          holdParent = false
          lateStarted.resolve()
          await late.promise
          await route.fulfill({ response, json }).catch(() => {})
          lateFinished.resolve()
        } else await route.fulfill({ response, json }).catch(() => {})
      }
      await page.route(parentApi, route => respondBoard(route, north))
      await page.route(childApi, async route => {
        await childRead.promise
        if (denied) {
          if (denying) await laterReads.promise
          else {
            denying = true
            denialStarted.resolve()
            await releaseDenial.promise
          }
          return route.fulfill({ status: 404 }).catch(() => {})
        }
        return respondBoard(route, cedar)
      })
      await page.route(childApi + '/access/request', route => route.fulfill({ json: { status: 'revoked' } }))
      try {
        await page.emulateMedia({ colorScheme: 'light' })
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.goto(origin + '/boards/' + board.id)
        await expectBrand(page, 'Canvas QA', north)
        await expect(page.getByRole('link', { name: north.name + ' catalog' }).locator('img')).toHaveAttribute('src', north.mark!)
        const card = page.locator('[data-object="second"]').frameLocator('iframe')
        await expect(card.getByRole('heading', { name: 'Second card' })).toBeVisible()
        await expect(card.locator('body')).toHaveCSS('background-color', 'rgb(68, 170, 102)')
        await expectBrand(page, 'Canvas QA', north)
        await page.getByRole('button', { name: 'Present', exact: true }).click()
        const player = page.getByRole('dialog', { name: 'Canvas presentation' })
        await expect(player.locator('[data-presentation-screen="first"]').frameLocator('iframe').getByRole('heading', { name: 'First card' })).toBeVisible()
        await player.getByRole('button', { name: 'Next', exact: true }).click()
        const screen = player.locator('[data-presentation-screen="second"]').frameLocator('iframe')
        await expect(screen.getByRole('heading', { name: 'Second card' })).toBeVisible()
        await expect(screen.locator('body')).toHaveCSS('background-color', 'rgb(68, 170, 102)')
        await expectBrand(page, 'Canvas QA', north)
        await player.getByRole('button', { name: 'Exit presentation' }).click()
        holdParent = true
        await page.evaluate(() => window.dispatchEvent(new Event('online')))
        await lateStarted.promise
        await page.getByRole('button', { name: 'Open canvas' }).click()
        await expect(page).toHaveURL(origin + '/boards/' + child)
        await expectInstanceBrand(page, 'light')
        childRead.resolve()
        await expectBrand(page, 'Nested canvas', cedar)
        await expect(page.getByRole('link', { name: cedar.name + ' catalog' })).toContainText(cedar.monogram)
        late.resolve()
        await lateFinished.promise
        await expectBrand(page, 'Nested canvas', cedar)
        // A presence denial arrives during an authoritative board read.
        // Hold later reads so only this first 404 can close the canvas.
        denied = true
        await page.evaluate(() => window.dispatchEvent(new Event('online')))
        await denialStarted.promise
        await page.route(childApi + '/presence', route => route.request().method() === 'GET'
          ? route.fulfill({ status: 404 }) : route.continue())
        await page.evaluate(() => window.dispatchEvent(new Event('online')))
        await expectInstanceBrand(page, 'light')
        releaseDenial.resolve()
        await expect(page.getByRole('heading', { name: 'Access removed' })).toBeVisible()
        await expectInstanceBrand(page, 'light')
        await expect(page.getByRole('img', { name: instance.name })).toBeVisible()
      } finally {
        late.resolve()
        childRead.resolve()
        releaseDenial.resolve()
        laterReads.resolve()
      }
    }, config)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
