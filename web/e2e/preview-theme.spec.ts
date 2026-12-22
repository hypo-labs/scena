import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import type { APIRequestContext, FrameLocator, Page } from '@playwright/test'
import type { CanvasObject } from '../src/canvas/model'
import type { PreviewTheme } from '../src/preview/preview-protocol'
import { previewMessage } from '../src/preview/preview-protocol'
import { withBoard } from './canvas-fixture'

const example = new URL('../../tests/fixtures/themed-cover.html', import.meta.url)
const cover = readFileSync(example, 'utf8')
const marker = '<meta name="scena:theme" content="v1">'
const unmarked = cover.replace(marker, '')
const unknownVersion = cover.replace(marker, '<meta name="scena:theme" content="v2">')
const light = {
  action: '#593628', 'on-action': '#fffaf4', paper: '#faf9f6', text: '#382820', panel: '#f6f4ef', border: '#ded9d0',
}
const dark = {
  action: '#f1b18d', 'on-action': '#321d13', paper: '#211e1b', text: '#f5ebe2', panel: '#2e2925', border: '#50463f',
}
const custom = { ...dark, action: '#a4d6ff', 'on-action': '#102135' }
const roles = Object.keys(light)
type ThemePacket = { type: 'theme', version: 'v1', colors: PreviewTheme }
type ThemeProbe = typeof window & { themeProbe: { packets: ThemePacket[], ports: MessagePort[], ready: string[] } }

async function probeTheme(page: Page) {
  await page.addInitScript(() => {
    if (window !== top) return
    // Avoid the first-use dialog's asynchronous return of focus to the toolbar.
    localStorage.setItem('scena/display-name', '')
    const probe: ThemeProbe['themeProbe'] = (window as ThemeProbe).themeProbe = {
      packets: [], ports: [], ready: [],
    }
    const original = MessagePort.prototype.postMessage
    MessagePort.prototype.postMessage = function (message, options?: Transferable[] | StructuredSerializeOptions) {
      if (message?.type === 'theme') {
        probe.packets.push(message)
        if (!probe.ports.includes(this)) probe.ports.push(this)
      }
      Reflect.apply(original, this, [message, options])
    }
    addEventListener('message', event => {
      if (typeof event.data !== 'string') return
      try {
        if (JSON.parse(event.data)?.type === 'ready') probe.ready.push(event.data)
      } catch {}
    })
  })
}

async function expectPalette(frame: FrameLocator, palette: PreviewTheme | null) {
  await expect.poll(() => frame.locator('html').evaluate((root, keys) =>
    Object.fromEntries(keys.map(role => [role, (root as HTMLElement).style.getPropertyValue('--scena-' + role)])),
  roles)).toEqual(palette ?? Object.fromEntries(roles.map(role => [role, ''])))
}

async function publish(request: APIRequestContext, origin: string, title: string, html: string, review?: string) {
  const response = await request.post(origin + '/api/publish', { data: { title, html, review } })
  expect(response.ok()).toBe(true)
  return (await response.json()).review_id as string
}

async function waitForReview(page: Page) {
  await expect(page.getByRole('status', { includeHidden: true }).filter({ hasText: /^Ready$/ })).toBeAttached()
  const skip = page.getByRole('dialog', { name: 'Your display name' }).getByRole('button', { name: 'Skip' })
  if (await skip.isVisible()) await skip.click()
}

test('validates the theme capability on the current preview ready message', () => {
  const frame = {} as Window
  // An opted-in review can also have an online grant and submission access.
  const generation = 'a'.repeat(64) + '-0-' + 'b'.repeat(36) + '-submit'
  const documentId = 'd'.repeat(36)
  const envelope = { type: 'ready', generation, document: documentId }
  const receive = (message: unknown, source = frame, origin = 'null') =>
    previewMessage({ source, origin, data: JSON.stringify(message) } as MessageEvent, frame, generation, documentId)
  expect(receive(envelope)).toEqual(envelope)
  expect(receive({ ...envelope, theme: 'v1' })).toEqual({ ...envelope, theme: 'v1' })
  expect(receive({ ...envelope, theme: 'v2' })).toBeNull()
  expect(receive({ ...envelope, theme: 'v1', name: 'Studio' })).toBeNull()
  expect(receive({ ...envelope, theme: 'v1', document: 'e'.repeat(36) })).toBeNull()
  expect(receive({ ...envelope, theme: 'v1', generation: 'revision-1' })).toBeNull()
  expect(receive({ ...envelope, theme: 'v1' }, {} as Window)).toBeNull()
  expect(receive({ ...envelope, theme: 'v1' }, frame, 'http://localhost')).toBeNull()
})

// Intercept the real hello in a new document before the injected bridge sees it.
async function interceptHello(page: Page, mode: 'legacy' | 'hold') {
  await page.addInitScript(mode => {
    if (window === top) return
    const intercept = (event: MessageEvent) => {
      if (event.source !== parent || typeof event.data !== 'string') return
      const hello = JSON.parse(event.data)
      if (hello.type !== 'hello') return
      event.stopImmediatePropagation()
      removeEventListener('message', intercept, true)
      document.documentElement.setAttribute('data-test-hello', event.data)
      if (mode === 'legacy') delete hello.theme
      const deliver = () => dispatchEvent(new MessageEvent('message', {
        data: JSON.stringify(hello), source: event.source, origin: event.origin, ports: [...event.ports],
      }))
      if (mode === 'hold') addEventListener('release-test-hello', deliver, { once: true })
      else deliver()
    }
    addEventListener('message', intercept, true)
  }, mode)
}

test('legacy shell hello with a lifetime port keeps the original ready format', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const review = await publish(request, origin, 'Cover', cover)
    await probeTheme(page)
    await interceptHello(page, 'legacy')
    await page.goto(origin + '/reviews/' + review)
    await waitForReview(page)
    const frame = page.frameLocator('iframe[title="Artifact preview"]')
    const hello = JSON.parse((await frame.locator('html').getAttribute('data-test-hello'))!)
    expect(hello.theme).toBe('v1')
    expect(await page.evaluate(() => (window as ThemeProbe).themeProbe.ready.map(data => JSON.parse(data))))
      .toEqual([{ type: 'ready', generation: hello.generation, document: hello.document }])
    await expectPalette(frame, null)
    await expect(frame.getByRole('button', { name: 'Mark ready' })).toHaveCSS('background-color', 'rgb(22, 71, 120)')
    expect(await page.evaluate(() => (window as ThemeProbe).themeProbe.packets)).toEqual([])
  })
})

test('standalone review sends only six colors and updates the same document', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const review = await publish(request, origin, 'Cover', cover)
    await probeTheme(page)
    await page.emulateMedia({ colorScheme: 'light' })
    await page.setViewportSize({ width: 460, height: 420 })
    await page.goto(origin + '/reviews/' + review)
    await waitForReview(page)
    const frame = page.frameLocator('iframe[title="Artifact preview"]')
    const button = frame.getByRole('button', { name: 'Mark ready' })
    const input = frame.getByLabel('Review note')
    await expectPalette(frame, light)
    await expect(button).toHaveCSS('background-color', 'rgb(89, 54, 40)')
    expect(await page.evaluate(() => (window as ThemeProbe).themeProbe.packets[0])).toEqual({
      type: 'theme', version: 'v1', colors: light,
    })
    await input.fill('Keep this draft')
    await expect(input).toBeFocused()
    await input.evaluate((node: HTMLTextAreaElement) => {
      document.body.style.minHeight = '150vh'
      node.setSelectionRange(5, 9)
      window.scrollTo(0, 64)
    })
    const state = () => input.evaluate((node: HTMLTextAreaElement) => ({
      value: node.value, start: node.selectionStart, end: node.selectionEnd, scroll: scrollY,
      focused: document.activeElement === node,
    }))
    const original = await state()
    expect(original.scroll).toBeGreaterThan(0)
    expect(original.focused).toBe(true)
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expectPalette(frame, dark)
    await expect(button).toHaveCSS('background-color', 'rgb(241, 177, 141)')
    expect(await state()).toEqual(original)
    expect(await frame.locator('html').evaluate(root => getComputedStyle(root).colorScheme)).toBe('light')

    // Root theme changes also work independently of the system preference.
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
    await expectPalette(frame, light)
    expect(await state()).toEqual(original)
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
    await expectPalette(frame, dark)
    expect(await state()).toEqual(original)

    // Future instance and organization palettes use the root's inline Margin variables.
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--margin-action', '#a4d6ff')
      document.documentElement.style.setProperty('--margin-on-action', '#102135')
    })
    await expectPalette(frame, custom)
    expect(await state()).toEqual(original)
    expect(await page.evaluate(() => (window as ThemeProbe).themeProbe.ports.length)).toBe(1)

    // Reject malformed packets atomically. A valid packet at the end proves
    // the port has processed the preceding messages.
    await frame.locator('html').evaluate(root => {
      root.setAttribute('data-theme-mutations', '')
      new MutationObserver(records => {
        root.setAttribute('data-theme-mutations', String(records.length +
          Number(root.getAttribute('data-theme-mutations'))))
      }).observe(root, { attributes: true, attributeFilter: ['style'] })
    })
    await page.evaluate(palette => {
      const port = (window as ThemeProbe).themeProbe.ports[0]!
      const message = { type: 'theme', version: 'v1', colors: palette }
      const wrong = { ...palette, action: '#123456', paper: '#234567' }
      const { border, ...missing } = wrong
      port.postMessage({ ...message, version: 'v2', colors: wrong })
      port.postMessage({ ...message, colors: missing })
      port.postMessage({ ...message, colors: { ...wrong, name: '#123456' } })
      port.postMessage({ ...message, colors: { ...wrong, action: 'url(https://example.com)' } })
      port.postMessage({ ...message, colors: { ...wrong, action: '#123456\n' } })
      port.postMessage({ ...message, colors: wrong, name: 'Studio' })
      port.postMessage(message)
    }, light)
    await expectPalette(frame, light)
    // The only style mutations are the six writes in the final valid packet.
    await expect(frame.locator('html')).toHaveAttribute('data-theme-mutations', '6')

    const exported = await request.get(origin + '/api/reviews/' + review + '/export')
    expect(await exported.body()).toEqual(Buffer.from(cover))
    expect(readFileSync(example, 'utf8')).toBe(cover)

    // A replacement document has to opt in again. The old document port and
    // even a delayed ready message from that document cannot grant access.
    await publish(request, origin, 'Cover', unmarked, review)
    await expect(frame.locator('meta[name="scena:theme"]')).toHaveCount(0)
    await waitForReview(page)
    await page.evaluate(palette => {
      const probe = (window as ThemeProbe).themeProbe
      probe.ports[0]!.postMessage({ type: 'theme', version: 'v1', colors: palette })
      window.dispatchEvent(new MessageEvent('message', {
        data: probe.ready[0], origin: 'null',
        source: document.querySelector('iframe')!.contentWindow,
      }))
      document.documentElement.style.setProperty('--margin-action', '#1a2b3c')
    }, custom)
    await expectPalette(frame, null)
    await expect(button).toHaveCSS('background-color', 'rgb(22, 71, 120)')
    expect(await page.evaluate(() => (window as ThemeProbe).themeProbe.ports.length)).toBe(1)

    await publish(request, origin, 'Cover', cover, review)
    await expectPalette(frame, { ...custom, action: '#1a2b3c' })
    await page.evaluate(palette => {
      const probe = (window as ThemeProbe).themeProbe
      probe.ports[0]!.postMessage({ type: 'theme', version: 'v1', colors: palette })
      document.documentElement.style.setProperty('--margin-action', '#2b3c4d')
    }, light)
    await expectPalette(frame, { ...custom, action: '#2b3c4d' })
    expect(await page.evaluate(() => (window as ThemeProbe).themeProbe.ports.length)).toBe(2)
  })
})

test('same-generation navigation rejects a stale ready while the new hello is pending', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const review = await publish(request, origin, 'Cover', cover)
    await probeTheme(page)
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto(origin + '/reviews/' + review)
    await waitForReview(page)
    const frame = page.frameLocator('iframe[title="Artifact preview"]')
    await expectPalette(frame, light)
    const pick = page.getByRole('button', { name: 'Pick element', includeHidden: true })
    await expect(pick).toBeEnabled()
    await interceptHello(page, 'hold')
    await frame.locator('html').evaluate(() => location.reload())
    await expect(frame.locator('html')).toHaveAttribute('data-test-hello', /"type":"hello"/)
    const hello = JSON.parse((await frame.locator('html').getAttribute('data-test-hello'))!)
    const previous = await page.evaluate(() => JSON.parse((window as ThemeProbe).themeProbe.ready[0]!))
    expect(hello.generation).toBe(previous.generation)
    expect(hello.document).not.toBe(previous.document)
    await expectPalette(frame, null)
    await expect(pick).toBeDisabled()
    await page.evaluate(palette => {
      const probe = (window as ThemeProbe).themeProbe
      probe.ports[0]!.postMessage({ type: 'theme', version: 'v1', colors: palette })
      window.dispatchEvent(new MessageEvent('message', {
        data: probe.ready[0], origin: 'null',
        source: document.querySelector('iframe')!.contentWindow,
      }))
      document.documentElement.style.setProperty('--margin-action', '#1a2b3c')
    }, custom)
    // Let the shell process the replay and the root style mutation before releasing hello.
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await expect(pick).toBeDisabled()
    await expectPalette(frame, null)
    expect(await page.evaluate(() => (window as ThemeProbe).themeProbe.ports.length)).toBe(1)
    await frame.locator('html').evaluate(() => dispatchEvent(new Event('release-test-hello')))
    await expectPalette(frame, { ...light, action: '#1a2b3c' })
    await waitForReview(page)
    await expect(pick).toBeEnabled()
    expect(await page.evaluate(() => (window as ThemeProbe).themeProbe.ports.length)).toBe(2)
  })
})

test('board and presentation keep unmarked and unknown-version siblings on authored colors', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const cards: CanvasObject[] = []
    for (const [id, html] of [['cover', cover], ['fixed', unmarked], ['future', unknownVersion]] as const) {
      const review = await publish(request, origin, id, html)
      cards.push({ id, kind: 'artifact', review, text: id, x: cards.length * 440, y: 0, w: 400, h: 360 })
    }
    const edge: CanvasObject = { id: 'next', kind: 'connection', from: 'cover', to: 'fixed', x: 0, y: 0, w: 20, h: 20 }
    const api = origin + '/api/boards/' + board.id
    expect((await request.post(api, { data: { version: board.version, put: [...cards, edge] } })).ok()).toBe(true)
    await probeTheme(page)
    await page.emulateMedia({ colorScheme: 'light' })
    await page.setViewportSize({ width: 1680, height: 900 })
    await page.goto(origin + '/boards/' + board.id)
    const card = (id: string) => page.locator('article[data-object="' + id + '"]')
    const frame = (id: string) => card(id).frameLocator('iframe')
    await expectPalette(frame('cover'), light)
    await expectPalette(frame('fixed'), null)
    await expectPalette(frame('future'), null)
    expect(await page.evaluate(() => (window as ThemeProbe).themeProbe.ports.length)).toBe(1)
    await card('cover').getByRole('button', { name: 'Interact with preview' }).click()
    await frame('cover').getByLabel('Review note').fill('Canvas draft')
    await card('cover').getByRole('button', { name: 'Exit preview' }).click()
    await page.keyboard.press('Escape')
    const menu = page.getByRole('button', { name: /^Color theme/ })
    await menu.click()
    await page.getByRole('menuitemradio', { name: 'Dark' }).click()
    await expectPalette(frame('cover'), dark)
    await expect(frame('cover').getByLabel('Review note')).toHaveValue('Canvas draft')
    for (const id of ['fixed', 'future']) {
      await expectPalette(frame(id), null)
      await expect(frame(id).getByRole('button')).toHaveCSS('background-color', 'rgb(22, 71, 120)')
    }
    expect(await page.evaluate(() => (window as ThemeProbe).themeProbe.ports.length)).toBe(1)

    await page.emulateMedia({ colorScheme: 'dark' })
    await menu.click()
    await page.getByRole('menuitemradio', { name: 'Automatic' }).click()
    await expectPalette(frame('cover'), dark)
    await page.getByRole('button', { name: 'Present' }).click()
    const player = page.getByRole('dialog', { name: 'Canvas presentation' })
    const screen = (id: string) => player.locator('[data-presentation-screen="' + id + '"]').frameLocator('iframe')
    await expectPalette(screen('cover'), dark)
    await screen('cover').getByLabel('Review note').fill('Presentation draft')
    await player.getByRole('button', { name: 'Next', exact: true }).click()
    await expectPalette(screen('fixed'), null)
    await page.emulateMedia({ colorScheme: 'light' })
    await expectPalette(frame('cover'), light)
    await expectPalette(screen('cover'), light)
    await expectPalette(screen('fixed'), null)
    await player.getByRole('button', { name: 'Back' }).click()
    await expect(screen('cover').getByLabel('Review note')).toHaveValue('Presentation draft')
    await player.getByRole('button', { name: 'Exit presentation' }).click()
    await expect(frame('cover').getByLabel('Review note')).toHaveValue('Canvas draft')
    await expectPalette(frame('fixed'), null)
    await expectPalette(frame('future'), null)
  })
})

test('portable cover keeps its fallbacks and interaction outside Scena', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto(example.href)
  await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(248, 250, 252)')
  await expect(page.getByRole('button')).toHaveCSS('background-color', 'rgb(22, 71, 120)')
  await page.getByLabel('Review note').fill('Offline draft')
  await page.getByRole('button', { name: 'Mark ready' }).click()
  await expect(page.getByRole('status')).toHaveText('Ready for review')
  await expect(page.getByLabel('Review note')).toHaveValue('Offline draft')
})
