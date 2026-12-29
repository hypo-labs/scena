import { scenaEnv } from './environment'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { withBoard } from './canvas-fixture'

const binary = fileURLToPath(new URL('../../target/debug/scena', import.meta.url))
const fixture = readFileSync(new URL('../../tests/fixtures/proposal.html', import.meta.url), 'utf8')
const replyContract = JSON.parse(readFileSync(new URL('../../tests/fixtures/reply-contract.json', import.meta.url), 'utf8'))

type MeasureCommand = { generation: string, document: string, request: string, targets: unknown[] }
type GeometryProbe = Window & { probe: {
  pause: boolean, latest?: MeasureCommand, held?: string, staleDelivered: boolean,
} }
type OutlineProbe = Window & { outlineProbe: {
  paused: boolean, dirty: number, held?: MessageEvent, release: () => void,
} }
type SelectionProbe = Window & { selectionProbe: { hold: boolean, held?: MessageEvent } }

function openReview(html: string) {
  const run = mkdtempSync(join(tmpdir(), 'scena-e2e-'))
  const profile = join(run, 'profile')
  const source = join(run, 'proposal.html')
  const cliOptions = {
    encoding: 'utf8' as const,
    env: { ...scenaEnv, SCENA_PROFILE: profile, SCENA_CONFIG: join(run, 'config.json') },
    timeout: 20_000,
  }
  const dispose = () => {
    if (existsSync(join(profile, 'owner.json'))) execFileSync(binary, ['stop'], cliOptions)
    rmSync(run, { recursive: true, force: true })
  }
  try {
    writeFileSync(source, html)
    const stdout = execFileSync(binary, ['open', '--no-browser', source], cliOptions)
    const launcher = stdout.split('\n').find(line => line.startsWith('file://'))
    if (!launcher) throw new Error('Scena did not print a file:// launcher')
    return { launcher, source, profile, dispose, cli: (...args: string[]) => execFileSync(binary, args, cliOptions) }
  } catch (error) {
    dispose()
    throw error
  }
}

async function prepareControls(page: Page) {
  await waitForPreview(page)
  const skip = page.getByRole('dialog', { name: 'Your display name' }).getByRole('button', { name: 'Skip' })
  if (await skip.isVisible()) await skip.click()
  const expand = page.getByRole('button', { name: 'Expand review controls' })
  if (await expand.isVisible()) await expand.click()
}

async function waitForPreview(page: Page) {
  await expect(page.getByRole('status', { includeHidden: true }).filter({ hasText: /^Ready$/ })).toBeAttached()
}

async function openOnlyThread(page: Page) {
  await prepareControls(page)
  await page.getByRole('button', { name: 'Threads, 1 open' }).click()
  await page.locator('[data-thread-row]').click()
}

const comment = 'Where do we check whether it is safe to switch traffic?'

const apiHtml = `<!doctype html><meta name="scena:connect" content="https://api.example.org">
  <meta name="scena:connect" content="https://blocked.example.org">
  <output id="result">Waiting</output><script>
    Promise.all(['https://api.example.org/value', 'https://blocked.example.org/value'].map(async url => {
      try { return await (await fetch(url, {credentials:'omit'})).text() } catch { return 'offline' }
    })).then(results => document.getElementById('result').textContent = results.join(', '))
  </script>`

async function skipName(page: Page) {
  await expect(page.getByRole('status', { includeHidden: true }).filter({ hasText: /^Ready$/ })).toBeAttached()
  const skip = page.getByRole('dialog', { name: 'Your display name' }).getByRole('button', { name: 'Skip' })
  if (await skip.isVisible()) await skip.click()
}

function connectionDialog(page: Page) {
  return page.getByRole('dialog', { name: 'External connections' })
}

function connectionButton(page: Page, online = false) {
  return page.getByRole('button', { name: 'Connections ' + (online ? 'On' : 'Off') })
}

async function allowConnections(page: Page, remember = false) {
  await connectionButton(page).click()
  const consent = connectionDialog(page)
  const checkbox = consent.getByRole('checkbox', { name: 'Remember my choice for this revision' })
  await expect(checkbox).not.toBeChecked()
  if (remember) await checkbox.check()
  await consent.getByRole('button', { name: 'Allow' }).click()
}

test('requires reader consent for approved API requests and resets it on revision change', async ({ page }) => {
  const review = openReview(apiHtml)
  let approvedCalls = 0
  let blockedCalls = 0
  await page.route('https://api.example.org/**', async route => {
    approvedCalls++
    await route.fulfill({ body: 'live', headers: { 'Access-Control-Allow-Origin': '*' } })
  })
  await page.route('https://blocked.example.org/**', async route => {
    blockedCalls++
    await route.fulfill({ body: 'blocked', headers: { 'Access-Control-Allow-Origin': '*' } })
  })
  try {
    review.cli('open', review.source, '--no-browser', '--allow-connect', 'https://api.example.org')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(review.launcher)
    await skipName(page)
    const frame = page.locator('iframe[title="Artifact preview"]')
    const result = page.frameLocator('iframe[title="Artifact preview"]').locator('#result')
    const bounds = await frame.boundingBox()
    expect(bounds).toEqual({ x: 0, y: 0, width: 390, height: 844 })
    await expect(result).toHaveText('offline, offline')
    expect(approvedCalls).toBe(0)
    const consent = connectionDialog(page)
    const dock = page.locator('footer[aria-label="Review controls"]')
    expect((await dock.boundingBox())!.height).toBeLessThanOrEqual(52)
    const chevron = (await page.getByRole('button', { name: 'Expand review controls' }).boundingBox())!
    expect(chevron.width).toBeGreaterThanOrEqual(44)
    expect(chevron.height).toBeGreaterThanOrEqual(44)
    await connectionButton(page).click()
    await expect(consent.getByText('https://api.example.org', { exact: true })).toBeVisible()
    await expect(consent.getByText('https://blocked.example.org')).toHaveCount(0)
    await expect(consent).toContainText('send data from your browser')
    await expect(consent).toContainText('Unsaved changes')
    const panel = await consent.boundingBox()
    expect(panel?.width).toBe(390)
    expect(panel!.y + panel!.height).toBeCloseTo(844, 0)
    await consent.getByRole('button', { name: 'Keep off' }).click()
    await expect(connectionButton(page)).toBeFocused()
    expect(approvedCalls).toBe(0)
    await allowConnections(page)
    await expect(result).toHaveText('live, offline')
    await expect(connectionButton(page, true)).toBeFocused()
    expect(await frame.boundingBox()).toEqual(bounds)
    expect(approvedCalls).toBe(1)
    expect(blockedCalls).toBe(0)
    await connectionButton(page, true).click()
    await consent.getByRole('button', { name: 'Turn off' }).click()
    await expect(result).toHaveText('offline, offline')
    await allowConnections(page, true)
    await expect(result).toHaveText('live, offline')
    writeFileSync(review.source, apiHtml + '<p>Changed</p>')
    await expect(connectionButton(page, true)).toHaveCount(0)
    await expect(connectionButton(page)).toHaveCount(0)
    await expect(result).toHaveText('offline, offline')
    expect(await frame.boundingBox()).toEqual(bounds)
    expect(approvedCalls).toBe(2)
    expect(blockedCalls).toBe(0)
    review.cli('open', review.source, '--no-browser', '--allow-connect', 'https://api.example.org')
    await expect(connectionButton(page)).toBeVisible()
    await page.reload()
    await expect(connectionButton(page)).toBeVisible()
    await expect(result).toHaveText('offline, offline')
  } finally {
    review.dispose()
  }
})

test('keeps local history controls within the transfer workflow and returns to the live preview', async ({ page }) => {
  const review = openReview('<p>First revision</p>')
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const preview = page.frameLocator('iframe[title="Artifact preview"]').locator('p')
    const selector = page.getByRole('combobox', { name: 'Preview revision' })
    const frame = page.locator('iframe[title="Artifact preview"]')
    const bounds = await frame.boundingBox()
    await expect(preview).toHaveText('First revision')
    writeFileSync(review.source, '<p>Second revision</p>')
    await expect(preview).toHaveText('Second revision')
    await expect(selector).toHaveCount(0)
    expect(await frame.boundingBox()).toEqual(bounds)

    await page.getByRole('button', { name: 'Preview options' }).click()
    await page.getByRole('menuitem', { name: 'Transfer review' }).click()
    const heading = page.getByRole('heading', { name: 'Transfer review' })
    await expect(heading).toHaveCSS('font-family', /Instrument Sans/)
    await expect(heading).toHaveCSS('font-size', '18px')
    await expect(heading).toHaveCSS('font-weight', '650')
    await expect(selector).toHaveCSS('font-family', /Instrument Sans/)
    await expect(selector).toHaveCSS('height', '44px')
    await selector.selectOption({ label: 'Revision 1' })
    await expect(preview).toHaveText('First revision')
    await page.getByRole('button', { name: 'Close transfer panel' }).click()
    await expect(selector).toBeVisible()
    await selector.selectOption({ label: 'Revision 2 · Current' })
    await expect(preview).toHaveText('Second revision')
    await expect(selector).toHaveCount(0)

    writeFileSync(review.source, '<p>Third revision</p>')
    await expect(preview).toHaveText('Third revision')
    expect(await frame.boundingBox()).toEqual(bounds)
  } finally {
    review.dispose()
  }
})

test('remembers a connection only when requested and clears it across tabs and reissued grants', async ({ page, context }) => {
  const review = openReview(apiHtml + '<input id="draft" aria-label="Draft">')
  await context.route('https://api.example.org/**', route => route.fulfill({ body: 'live', headers: { 'Access-Control-Allow-Origin': '*' } }))
  try {
    review.cli('open', review.source, '--no-browser', '--allow-connect', 'https://api.example.org')
    await page.goto(review.launcher)
    await skipName(page)
    const result = page.frameLocator('iframe').locator('#result')
    await allowConnections(page)
    await expect(result).toHaveText('live, offline')
    await page.reload()
    await expect(result).toHaveText('offline, offline')
    const visitOnly = await context.newPage()
    await visitOnly.goto(review.launcher)
    await skipName(visitOnly)
    await allowConnections(visitOnly)
    const visitResult = visitOnly.frameLocator('iframe').locator('#result')
    const draft = visitOnly.frameLocator('iframe').locator('#draft')
    await expect(visitResult).toHaveText('live, offline')
    await draft.fill('Unsaved draft')
    await allowConnections(page, true)
    await page.reload()
    await expect(result).toHaveText('live, offline')
    const saved = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('scena/connections/')))
    expect(saved).toHaveLength(1)
    expect(saved[0]![1]).not.toContain('connect=')
    // A stale author credential cannot reuse an authenticated owner's remembered choice.
    const stale = await context.newPage()
    await stale.addInitScript(() => {
      if (window === window.top && location.pathname.startsWith('/reviews/')) {
        sessionStorage.setItem('/api' + location.pathname, '0'.repeat(64))
      }
    })
    await stale.goto(page.url())
    await expect(stale.frameLocator('iframe').locator('#result')).toHaveText('offline, offline')
    await stale.close()
    const other = await context.newPage()
    await other.goto(review.launcher)
    await expect(other.frameLocator('iframe').locator('#result')).toHaveText('live, offline')
    await visitOnly.evaluate(() => {
      window.addEventListener('storage', event => {
        if (!event.key?.startsWith('scena/connections/') || event.newValue !== null) return
        requestAnimationFrame(() => requestAnimationFrame(() => {
          document.documentElement.dataset.savedConnectionRevoked = 'true'
        }))
      })
    })
    await connectionButton(other, true).click()
    await connectionDialog(other).getByRole('button', { name: 'Turn off' }).click()
    await expect(connectionButton(page)).toBeVisible()
    await expect(result).toHaveText('offline, offline')
    await expect(connectionButton(other)).toBeVisible()
    await visitOnly.bringToFront()
    await expect(visitOnly.locator('html')).toHaveAttribute('data-saved-connection-revoked', 'true')
    await expect(connectionButton(visitOnly, true)).toBeVisible()
    await expect(visitResult).toHaveText('live, offline')
    await expect(draft).toHaveValue('Unsaved draft')
    await visitOnly.close()
    await page.reload()
    await expect(connectionButton(page)).toBeVisible()
    await allowConnections(page, true)
    await expect(result).toHaveText('live, offline')
    await expect(connectionButton(other)).toBeVisible()
    await other.close()
    // Reopening with an identical origin list after revocation yields a new grant.
    await connectionButton(page, true).click()
    await expect(connectionDialog(page)).toBeVisible()
    review.cli('open', review.source, '--no-browser', '--deny-connect')
    await expect(connectionButton(page, true)).toHaveCount(0)
    await expect(connectionDialog(page)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Expand review controls' })).toBeFocused()
    await expect(result).toHaveText('offline, offline')
    review.cli('open', review.source, '--no-browser', '--allow-connect', 'https://api.example.org')
    await expect(connectionButton(page)).toBeVisible()
    await page.reload()
    await expect(result).toHaveText('offline, offline')
  } finally { review.dispose() }
})

test('supports keyboard connections on a collapsed tablet dock and separate read-only peer consent', async ({ page, context }) => {
  const review = openReview(apiHtml)
  await context.route('https://api.example.org/**', route => route.fulfill({ body: 'live', headers: { 'Access-Control-Allow-Origin': '*' } }))
  try {
    const { review_id } = JSON.parse(review.cli('open', review.source, '--no-browser', '--json', '--allow-connect', 'https://api.example.org'))
    const { ip_url } = JSON.parse(review.cli('tailnet', review_id, '--ip', '127.0.0.1'))
    await page.setViewportSize({ width: 768, height: 1024 })
    await page.goto(ip_url)
    await skipName(page)
    await expect(page.getByRole('button', { name: 'Expand review controls' })).toBeVisible()
    const control = connectionButton(page)
    expect((await page.locator('footer[aria-label="Review controls"]').boundingBox())!.height).toBeLessThanOrEqual(52)
    await page.keyboard.press('Tab')
    await expect(control).toBeFocused()
    await page.keyboard.press('Enter')
    const dialog = connectionDialog(page)
    await expect(dialog.getByRole('heading')).toBeFocused()
    expect((await dialog.boundingBox())!.width).toBeLessThan(400)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(control).toBeFocused()
    await allowConnections(page, true)
    await expect(page.frameLocator('iframe').locator('#result')).toHaveText('live, offline')
    await page.reload()
    await expect(connectionButton(page, true)).toBeVisible()
    await expect(page.frameLocator('iframe').locator('#result')).toHaveText('live, offline')
    await page.getByRole('button', { name: 'Expand review controls' }).click()
    await expect(page.getByRole('button', { name: 'Comment', exact: true })).toBeDisabled()
    await expect(connectionButton(page, true)).toBeVisible()
    await page.goto(review.launcher)
    await skipName(page)
    await expect(connectionButton(page)).toBeVisible()
    await expect(page.frameLocator('iframe').locator('#result')).toHaveText('offline, offline')
  } finally { review.dispose() }
})

test('keeps connections visit-only when browser storage is unavailable', async ({ page }) => {
  const review = openReview(apiHtml)
  await page.addInitScript(() => {
    const fail = () => { throw new DOMException('Storage disabled', 'SecurityError') }
    Object.defineProperty(window, 'localStorage', { get: fail })
  })
  await page.route('https://api.example.org/**', route => route.fulfill({ body: 'live', headers: { 'Access-Control-Allow-Origin': '*' } }))
  try {
    review.cli('open', review.source, '--no-browser', '--allow-connect', 'https://api.example.org')
    await page.goto(review.launcher)
    await skipName(page)
    await allowConnections(page, true)
    await expect(page.frameLocator('iframe').locator('#result')).toHaveText('live, offline')
    await expect(page.getByText('Could not remember connections. Access is on for this visit.')).toBeVisible()
    await page.reload()
    await skipName(page)
    await expect(connectionButton(page)).toBeVisible()
    await expect(page.frameLocator('iframe').locator('#result')).toHaveText('offline, offline')
  } finally { review.dispose() }
})

test('makes a short list of long approved destinations keyboard scrollable', async ({ page }) => {
  const origins = Array.from({ length: 3 }, (_, index) =>
    `https://${index}-${'a'.repeat(60)}.${'b'.repeat(60)}.example.org`)
  const review = openReview(origins.map(origin => `<meta name="scena:connect" content="${origin}">`).join('') + '<p>Review</p>')
  try {
    review.cli('open', review.source, '--no-browser', ...origins.flatMap(origin => ['--allow-connect', origin]))
    await page.setViewportSize({ width: 320, height: 568 })
    await page.goto(review.launcher)
    await skipName(page)
    await connectionButton(page).click()
    const dialog = connectionDialog(page)
    const approved = dialog.getByRole('list', { name: 'Approved destinations' })
    await expect(approved.getByRole('listitem')).toHaveText(origins)
    expect(await approved.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
    await expect(approved).toHaveAttribute('tabindex', '0')
    await dialog.getByRole('button', { name: 'Close external connections' }).focus()
    await page.keyboard.press('Tab')
    await expect(approved).toBeFocused()
    await expect(approved).toHaveCSS('outline-style', 'solid')
    await expect(approved).toHaveCSS('outline-width', '2px')
    await page.keyboard.press('ArrowDown')
    await expect.poll(() => approved.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  } finally { review.dispose() }
})

test.describe('connections on a small touch display', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 568 } })

  test('keeps the dock, selection, destination list and comment pin reachable', async ({ page }) => {
    const origins = Array.from({ length: 12 }, (_, index) => `https://${index}-${'a'.repeat(56)}.example.org:8443`)
    const declarations = origins.map(origin => `<meta name="scena:connect" content="${origin}">`).join('')
    const review = openReview(fixture.replace('<head>', '<head>' + declarations)
      .replace('</nav>', '</nav><p id="passage">Select these words on the small display.</p>'))
    try {
      review.cli('open', review.source, '--no-browser', ...origins.flatMap(origin => ['--allow-connect', origin]))
      await page.goto(review.launcher)
      await skipName(page)
      const expand = page.getByRole('button', { name: 'Expand review controls' })
      await expect(expand).toHaveText('Review')
      await expand.tap()
      const more = page.getByRole('button', { name: 'Preview options' })
      await expect(page.locator('.review-toolbar').getByRole('button').last()).toHaveAccessibleName('Preview options')
      await more.tap()
      await page.getByRole('menuitem', { name: 'Hide controls', exact: true }).tap()
      await page.getByRole('button', { name: 'Hide controls', exact: true }).tap()
      await expect(more).toBeHidden()
      await expect(expand).toBeHidden()
      await connectionButton(page).tap()
      await connectionDialog(page).getByRole('button', { name: 'Keep off' }).tap()
      await page.getByRole('button', { name: 'Expand review controls' }).tap()
      const frame = page.locator('iframe[title="Artifact preview"]')
      const passage = frame.contentFrame().locator('#passage')
      const dock = page.locator('footer[aria-label="Review controls"]')
      await passage.evaluate(element => {
        const range = document.createRange()
        range.selectNodeContents(element)
        window.getSelection()?.addRange(range)
      })
      const action = page.getByRole('button', { name: 'Comment on selected text' })
      await expect(action).toBeVisible()
      await expect(connectionButton(page)).toBeVisible()
      const bounds = (await dock.boundingBox())!
      expect(bounds.x).toBeGreaterThanOrEqual(0)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(320)
      await action.tap()
      const commentDialog = page.getByRole('dialog', { name: 'Comment' })
      await commentDialog.getByRole('textbox', { name: 'Comment' }).fill('Selection remains reviewable.')
      await commentDialog.getByRole('button', { name: 'Post comment' }).tap()
      await expect(commentDialog).toHaveCount(0)
      await page.getByRole('button', { name: 'Expand review controls' }).tap()
      await expect(page.locator('[data-thread-pin]')).toBeVisible()
      await connectionButton(page).tap()
      const dialog = connectionDialog(page)
      await expect(dialog).toHaveCSS('padding', '20px')
      expect(await dialog.evaluate(element => element.scrollWidth === element.clientWidth)).toBe(true)
      const approved = dialog.getByRole('list', { name: 'Approved destinations' })
      await expect(approved.getByRole('listitem')).toHaveText([...origins].sort())
      expect(await approved.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
      expect(await approved.evaluate(element => element.scrollWidth === element.clientWidth)).toBe(true)
      await dialog.getByRole('button', { name: 'Keep off' }).tap()
      await expect(page.locator('[data-thread-pin]')).toBeVisible()
      await page.locator('[data-thread-pin]').tap()
      await expect(page.getByText('Selection remains reviewable.')).toBeVisible()
    } finally { review.dispose() }
  })
})

test('updates the review tab title when the artifact title changes', async ({ page }) => {
  const html = '<!doctype html><title>Release notes</title><h1>Notes</h1>'
  const review = openReview(html)
  try {
    await page.goto(review.launcher)
    await expect(page).toHaveTitle('Release notes · Scena')
    await expect(connectionButton(page)).toHaveCount(0)
    await expect(connectionDialog(page)).toHaveCount(0)

    writeFileSync(review.source, html.replace('Release notes', 'Updated notes'))
    await expect(page).toHaveTitle('Updated notes · Scena')

    writeFileSync(review.source, html.replace('<title>Release notes</title>', ''))
    await expect(page).toHaveTitle('Untitled artifact · Scena')
  } finally {
    review.dispose()
  }
})

test.describe('phone preferences', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('remembers Skip and separate tours across owner restarts in one profile', async ({ page }) => {
    const review = openReview(fixture)
    const other = openReview(fixture)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    try {
      await page.goto(review.launcher)
      await button('Skip').tap()
      await button('Skip tour').tap()
      const canvas = () => JSON.parse(review.cli('board', 'create', 'Preference check')).browser_url
      await page.goto(canvas())
      await button('Skip tour').tap()
      await page.goto(other.launcher)
      await expect(button('Skip')).toBeVisible()

      review.cli('stop')
      const source = join(review.source, '..', 'second.html')
      writeFileSync(source, fixture)
      const { browser_url } = JSON.parse(review.cli('open', '--no-browser', '--json', source))
      await page.goto(browser_url)
      await waitForPreview(page)
      await expect(button('Skip')).toBeHidden()
      await expect(button('Start tour')).toBeHidden()
      await button('Expand review controls').tap()
      await button('Preview options').tap()
      await page.getByRole('menuitem', { name: 'Replay review tour' }).tap()
      await button('Exit tour').tap()
      await page.goto(canvas())
      await expect(button('Comment area')).toBeVisible()
      await expect(button('Start tour')).toBeHidden()
    } finally {
      review.dispose()
      other.dispose()
    }
  })

  test('keeps edited names across peer ports and separates browsers and private launchers', async ({ page, browser }) => {
    const review = openReview(fixture)
    const other = await browser.newPage()
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const input = page.getByRole('textbox', { name: /Display name/ })
    const edit = async () => {
      await button('Preview options').tap()
      await page.getByRole('menuitem', { name: 'Display name' }).tap()
    }
    function share(name: string) {
      const source = join(review.source, '..', name + '.html')
      writeFileSync(source, fixture)
      const { review_id } = JSON.parse(review.cli('open', '--no-browser', '--json', source))
      return new URL(JSON.parse(review.cli('tailnet', review_id, '--ip', '127.0.0.1', '--write')).ip_url)
    }
    try {
      const first = share('first')
      const second = share('second')
      expect(first.port).not.toEqual(second.port)
      await page.goto(first.href)
      await input.fill('Ana')
      await button('Save name').tap()
      await button('Skip tour').tap()
      await button('Expand review controls').tap()
      await edit()
      await input.fill('Ana Silva')
      await button('Save name').tap()

      await page.goto(second.href)
      await waitForPreview(page)
      await expect(input).toBeHidden()
      await expect(button('Start tour')).toBeHidden()
      await button('Expand review controls').tap()
      await edit()
      await expect(input).toHaveValue('Ana Silva')
      await other.goto(second.href)
      await expect(other.getByRole('button', { name: 'Skip', exact: true })).toBeVisible()
      await page.goto(review.launcher)
      await expect(button('Skip')).toBeVisible()

      const path = '/api/preferences/peer' + first.pathname
      const request = page.context().request
      const headers = { Origin: first.origin, 'Content-Type': 'application/json' }
      const data = JSON.stringify('read')
      expect((await request.post(first.origin + path, { headers, data })).status()).toBe(403)
      const auth = { ...headers, Authorization: 'Bearer ' + first.hash.slice(1) }
      expect((await request.post(first.origin + path, { headers: { ...auth, Origin: second.origin }, data })).status()).toBe(403)
      expect((await request.post(first.origin + path.replace('/peer/', '/local/'), { headers: auth, data })).status()).toBe(404)
      expect((await request.post(first.origin + path, { headers: auth, data: { name: 'a'.repeat(81) } })).status()).toBe(400)
    } finally {
      await other.close()
      review.dispose()
    }
  })
})

test('traps focus in the display name dialog and returns it to the opening control', async ({ page }) => {
  const review = openReview(fixture)
  const dialog = page.getByRole('dialog', { name: 'Your display name' })
  const displayName = dialog.getByRole('textbox', { name: 'Display name (optional)' })
  const commentButton = page.getByRole('button', { name: 'Comment', exact: true })
  const expand = page.getByRole('button', { name: 'Expand review controls' })
  const options = page.getByRole('button', { name: 'Preview options' })
  const save = dialog.getByRole('button', { name: 'Save name' })
  try {
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto(review.launcher)
    await expect(displayName).toBeFocused()
    await expect(dialog).toHaveCSS('padding', '20px')
    await expect(save).toHaveCSS('font-size', '14px')
    await expect(displayName).toHaveCSS('outline-color', 'rgb(141, 74, 39)')
    await expect(save).toBeDisabled()
    await expect(save).toHaveCSS('cursor', 'not-allowed')
    await expect(save).toHaveCSS('background-color', 'rgb(231, 225, 216)')
    const backdrop = page.locator('.identity-backdrop')
    await expect(backdrop).toHaveCSS('background-color', 'rgba(39, 23, 15, 0.627)')
    await expect(backdrop).toHaveCSS('backdrop-filter', 'blur(5px)')
    await expect(commentButton).toHaveCount(0)
    const preview = page.locator('iframe[title="Artifact preview"]')
    const previewBounds = await preview.boundingBox()
    expect(previewBounds).not.toBeNull()
    await page.keyboard.press('Tab')
    await expect(dialog.getByRole('button', { name: 'Skip' })).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(dialog.getByRole('button', { name: 'Close display name' })).toBeFocused()
    await dialog.getByRole('button', { name: 'Skip' }).click()
    await expect(expand).toBeFocused()
    await expect(dialog).toHaveCount(0)
    expect(await preview.boundingBox()).toEqual(previewBounds)

    await page.reload()
    await prepareControls(page)
    await options.click()
    await page.getByRole('menuitem', { name: 'Display name' }).click()
    await expect(displayName).toBeFocused()
    await displayName.fill('Draft name')
    await expect(save).toBeEnabled()
    await expect(save).toHaveCSS('cursor', 'pointer')
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(options).toBeFocused()
    await options.click()
    await page.getByRole('menuitem', { name: 'Display name' }).click()
    await expect(displayName).toHaveValue('')
    await displayName.fill('Marcos')
    await save.click()
    await expect(dialog).toBeHidden()
    await expect(options).toBeFocused()
  } finally {
    review.dispose()
  }
})

test('selects a control, searches and reveals its thread, and retries a durable reply', async ({ page, context }) => {
  test.setTimeout(60_000)
  const review = openReview(fixture.replace('2. Cut over</button>', '2. Cut over <span id="cutover-icon" aria-hidden="true">›</span></button>')
    .replace('</nav>', '</nav><p id="public">Public note <output>Private output value</output></p>'))
  try {
    await page.goto(review.launcher)
    await expect(page.getByRole('button', { name: 'Comment', exact: true })).toBeHidden()
    await prepareControls(page)
    const preview = page.frameLocator('iframe[title="Artifact preview"]')
    const replicate = preview.getByRole('button', { name: '1. Replicate' })
    const cutover = preview.getByRole('button', { name: '2. Cut over' })
    await cutover.click()
    await expect(preview.getByText('Route new traffic to the replacement service.')).toBeVisible()
    await replicate.click()

    const inspect = page.getByRole('button', { name: 'Comment', exact: true })
    await inspect.click()
    await preview.locator('#public').hover()
    await expect(page.getByText('Public note', { exact: true })).toBeVisible()
    await expect(page.getByText('Private output value', { exact: false })).toHaveCount(0)
    await preview.locator('#cutover-icon').hover()
    await expect(replicate).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toBeHidden()
    await cutover.press('Escape')
    await expect(inspect).toBeFocused()
    await expect(inspect).toHaveAttribute('aria-pressed', 'false')

    await page.keyboard.press('Space')
    await expect(inspect).toHaveAttribute('aria-pressed', 'true')
    await inspect.click()
    await expect(inspect).toHaveAttribute('aria-pressed', 'false')
    await cutover.click()
    await expect(cutover).toHaveAttribute('aria-pressed', 'true')
    await replicate.click()

    await inspect.click()
    await expect(inspect).toHaveAttribute('aria-busy', 'false')
    await expect(page.locator('iframe[title="Artifact preview"]')).toBeFocused()
    await cutover.focus()
    await cutover.press('Enter')
    await expect(replicate).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toBeFocused()
    await expect(page.getByText('Selected element', { exact: true })).toBeVisible()
    await expect(page.getByText('Selected text', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Comment on selected text' })).toHaveCount(0)
    const draft = page.getByRole('textbox', { name: 'Comment', exact: true })
    await draft.fill(comment)
    await draft.press('End')
    await draft.press('Shift+Enter')
    await draft.pressSequentially('Check the rollback step.')
    await expect(draft).toHaveValue(comment + '\nCheck the rollback step.')
    await draft.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    await expect(draft).toBeVisible()
    await draft.press('Enter')
    await expect(page.getByRole('button', { name: 'Comment', exact: true })).toBeFocused()
    await expect(page.locator('#inbox-drawer')).toHaveCount(0)
    await openOnlyThread(page)
    const thread = page.getByRole('article', { name: 'Conversation' })
    await expect(thread).toContainText(comment)
    await expect(thread).toContainText('Check the rollback step.')
    await expect(thread.getByText('Check the rollback step.', { exact: false })).toHaveCSS('font-size', '15px')
    await expect(page.locator('#inbox-drawer label').filter({ hasText: /^Reply$/ })).toHaveCSS('font-size', '14px')
    const reply = page.getByRole('textbox', { name: 'Reply' })
    await expect(reply).not.toBeFocused()
    await expect(page.getByRole('button', { name: 'Post reply' })).toBeDisabled()

    await page.getByRole('button', { name: 'Back to inbox' }).click()
    const content = page.locator('.inbox-content')
    await expect(content).toHaveCSS('animation-duration', '0.16s')
    const query = page.getByRole('searchbox', { name: 'Search threads' })
    const open = page.getByRole('button', { name: 'Open 1', exact: true })
    const resolved = page.getByRole('button', { name: 'Resolved 0', exact: true })
    await expect(open).toHaveCSS('box-shadow', 'none')
    await open.hover()
    await expect(open).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await resolved.click()
    await expect(resolved).toHaveCSS('box-shadow', 'none')
    await expect(resolved).toHaveAttribute('aria-pressed', 'true')
    await open.click()
    await query.fill('safe to switch')
    await page.getByRole('button', { name: /Where do we check whether it is safe to switch traffic/ }).click()
    await expect(content).toHaveCSS('animation-duration', '0.16s')
    await expect(page.getByRole('heading', { name: 'Thread #1: 2. Cut over' })).toBeFocused()
    const revealStates = page.evaluate(() => new Promise<string[]>(resolve => {
      const states: string[] = []
      const observer = new MutationObserver(() => {
        const state = document.querySelector('[data-reveal-boundary] [role="status"]')?.textContent
        if (state) states.push(state)
        if (state === 'Attached') {
          observer.disconnect()
          resolve(states)
        }
      })
      observer.observe(document.body, { subtree: true, childList: true, characterData: true })
    }))
    await page.getByRole('button', { name: 'Show on artifact' }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Attached$/ })).toBeVisible()
    expect(await revealStates).not.toContain('Target unavailable')
    await expect(replicate).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Back to thread' }).click()
    await page.getByRole('button', { name: 'Back to inbox' }).click()
    await expect(query).toHaveValue('safe to switch')
    await page.getByRole('button', { name: 'Close inbox' }).click()
    const pin = page.getByRole('button', { name: /^Thread 1: .*Cut over/ })
    await expect(pin).toBeVisible()
    await expect(pin.getByText('1', { exact: true })).toHaveCSS('border-top-style', 'solid')
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await pin.click()
    await expect(thread).toContainText(comment)
    await expect(content).toHaveCSS('animation-name', 'none')

    const reader = await context.newPage()
    await reader.goto(page.url())
    await prepareControls(reader)
    await reader.getByRole('button', { name: /Threads, 1 open/ }).click()
    await reader.getByRole('button', { name: /Where do we check whether it is safe to switch traffic/ }).click()
    await expect(reader.getByRole('textbox', { name: 'Reply' })).toHaveCount(0)

    const attempts: unknown[] = []
    await page.route('**/threads/*/replies', async route => {
      attempts.push(route.request().postDataJSON())
      if (attempts.length === 1) {
        const accepted = await route.fetch()
        expect(accepted.ok()).toBeTruthy()
        expect(await accepted.json()).toMatchObject({
          id: expect.any(String),
          body: replyContract.response.body,
          created_at: expect.any(String),
        })
        await route.abort('failed')
      } else if (attempts.length === 2) await route.fulfill({ status: 429 })
      else await route.continue()
    })
    await reply.fill(replyContract.request.body)
    await page.getByRole('button', { name: 'Post reply' }).click()
    await expect(page.getByRole('button', { name: 'Retry reply' })).toBeEnabled()
    await expect(reply).toHaveValue(replyContract.request.body)
    await expect(reader.getByRole('article')).toContainText(replyContract.request.body)
    await page.reload()
    await prepareControls(page)
    await expect(pin).toBeVisible()
    await pin.click()
    await expect(reply).toHaveValue(replyContract.request.body)
    const retryReply = page.getByRole('button', { name: 'Retry reply' })
    await retryReply.click()
    await expect(page.getByText('Reply unconfirmed. Retry to check whether it was posted.')).toBeVisible()
    await retryReply.click()
    await expect(reply).toHaveValue('')
    expect(attempts[0]).toEqual({ attempt: expect.stringMatching(/^[a-f0-9-]{36}$/), body: replyContract.request.body })
    expect(attempts).toEqual([attempts[0], attempts[0], attempts[0]])
    await expect(thread.getByText(replyContract.request.body, { exact: true })).toHaveCount(1)

    await page.getByRole('button', { name: 'Back to inbox' }).click()
    await query.fill('rollback checklist')
    await page.getByRole('button', { name: /Where do we check whether it is safe to switch traffic/ }).click()
    await expect(page.getByRole('button', { name: /Thread actions|Comment actions|Reply actions|Copy reference/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'Resolve', exact: true }).click()
    await expect(page.getByRole('button', { name: /Threads, 0 open/ })).toBeVisible()
    await expect(pin).toBeHidden()
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(pin).toBeVisible()
    await page.getByRole('button', { name: 'Resolve', exact: true }).click()
    await expect(pin).toBeHidden()
    await page.getByRole('button', { name: 'Reopen', exact: true }).click()
    await expect(pin).toBeVisible()
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(pin).toBeHidden()
    await reader.close()
  } finally {
    review.dispose()
  }
})

test('renders the supported Markdown in comments and replies without changing saved bodies', async ({ page }) => {
  const review = openReview(fixture)
  const body = [
    '**Bold** and *italic* with `src/main.rs`.',
    '',
    '- First bullet', '- Second bullet',
    '',
    '3. First step', '4. Second step',
    '',
    '```html', '<button>Example</button>', '```',
    '',
    '[Documentation](https://example.com/docs)',
  ].join('\n')
  const unsafe = [
    '<script>window.markdownExecuted = true</script>',
    '<img src="https://example.com/raw-image" onerror="window.markdownExecuted = true">',
    '![External image](https://example.com/markdown-image)',
    '[Script link](javascript:alert(1))',
    '[Encoded link](&#x6a;avascript:alert(1))',
    '[Data link](data:text/html,unsafe)',
    '[Local link](file:///etc/passwd)',
    '[Relative link](/admin)',
    '[Protocol-relative link](//example.com)',
    '# Unsupported heading',
    '> Unsupported quote',
  ].join('\n\n')
  let imageRequests = 0
  await page.route('https://example.com/*image', async route => {
    imageRequests++
    await route.abort()
  })
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.frameLocator('iframe').getByRole('button', { name: '2. Cut over' }).click()
    const commentField = page.getByRole('textbox', { name: 'Comment', exact: true })
    await expect(commentField).toHaveAccessibleDescription('Markdown supported.')
    await commentField.fill(body)
    await expect(commentField).toHaveValue(body)
    await page.getByRole('button', { name: 'Post comment' }).click()
    await page.getByRole('button', { name: 'Threads, 1 open' }).click()
    const search = page.getByRole('searchbox', { name: 'Search threads' })
    await search.fill('Bold and italic')
    const row = page.locator('[data-thread-row]')
    await expect(row.locator('strong')).toHaveText('Bold')
    await expect(row.getByRole('link')).toHaveCount(0)
    await row.click()
    const conversation = page.getByRole('article', { name: 'Conversation' })
    await expect(conversation.locator('strong').filter({ hasText: 'Bold' })).toBeVisible()
    await expect(conversation.locator('em')).toHaveText('italic')
    await expect(conversation.locator('code').first()).toHaveText('src/main.rs')
    await expect(conversation.locator('ul > li')).toHaveText(['First bullet', 'Second bullet'])
    await expect(conversation.locator('ol')).toHaveAttribute('start', '3')
    await expect(conversation.locator('ol > li')).toHaveText(['First step', 'Second step'])
    await expect(conversation.locator('pre > code')).toHaveText('<button>Example</button>')
    const link = conversation.getByRole('link', { name: 'Documentation' })
    await expect(link).toHaveAttribute('href', 'https://example.com/docs')
    await expect(link).toHaveAttribute('target', '_blank')
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer')

    const replyField = page.getByRole('textbox', { name: 'Reply' })
    await expect(replyField).toHaveAccessibleDescription('Markdown supported.')
    await replyField.fill('*Author reply*')
    await page.getByRole('button', { name: 'Post reply' }).click()
    await expect(conversation.locator('em').filter({ hasText: 'Author reply' })).toBeVisible()
    const snapshot = await page.evaluate(async () => (await fetch('/api' + location.pathname)).json())
    const reference = snapshot.review + '/' + snapshot.threads[0].thread
    review.cli('threads', 'reply', reference, '--body', '**Agent reply** with *details*\n\n' + unsafe)
    await expect(conversation.locator('strong').filter({ hasText: 'Agent reply' })).toBeVisible()
    await expect(conversation).toContainText('<script>window.markdownExecuted = true</script>')
    await expect(conversation).toContainText('External image')
    await expect(conversation).toContainText('# Unsupported heading')
    await expect(conversation).toContainText('> Unsupported quote')
    await expect(conversation.locator('img, script, h1, h2, blockquote')).toHaveCount(0)
    await expect(conversation.getByRole('link')).toHaveCount(1)
    expect(imageRequests).toBe(0)
    expect(await page.evaluate(() => Object.hasOwn(window, 'markdownExecuted'))).toBe(false)

    const saved = JSON.parse(review.cli('threads', 'show', reference, '--json')).quoted_content
    expect(saved.body).toBe(body)
    expect(saved.replies.map((reply: { body: string }) => reply.body)).toEqual([
      '*Author reply*', '**Agent reply** with *details*\n\n' + unsafe,
    ])
    await page.getByRole('button', { name: 'Back to inbox' }).click()
    await search.fill('Agent reply with details')
    await expect(row).toHaveCount(1)
    await search.fill('**Agent reply**')
    await expect(row).toHaveCount(1)
    await page.reload()
    await openOnlyThread(page)
    await expect(page.getByRole('article').locator('strong').filter({ hasText: 'Agent reply' })).toBeVisible()
  } finally {
    review.dispose()
  }
})

test('distinguishes authors and agents and lets a named reader resolve', async ({ page, browser }) => {
  const review = openReview(fixture)
  const readerContext = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })
  try {
    await page.goto(review.launcher)
    await page.getByRole('textbox', { name: /Display name/ }).fill('Marcos')
    await page.getByRole('button', { name: 'Save name', exact: true }).click()
    await prepareControls(page)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.locator('iframe:not([inert])').waitFor()
    await page.frameLocator('iframe').getByRole('button', { name: '2. Cut over' }).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill(comment)
    await page.getByRole('button', { name: 'Post comment' }).click()
    await openOnlyThread(page)
    const conversation = page.getByRole('article', { name: 'Conversation' })
    await expect(conversation.getByText('Marcos', { exact: true })).toBeVisible()
    await expect(conversation.getByText('Author', { exact: true })).toBeVisible()

    const post = page.getByRole('button', { name: 'Post reply' })
    await expect(post).toBeDisabled()
    const before = await post.boundingBox()
    const inactive = await post.evaluate(button => getComputedStyle(button).backgroundColor)
    expect(inactive).not.toBe('rgba(0, 0, 0, 0)')
    await page.getByRole('textbox', { name: 'Reply' }).fill('An author reply.')
    await expect(post).toBeEnabled()
    expect(await post.boundingBox()).toEqual(before)
    await post.click()
    await expect(conversation.getByText('Author', { exact: true })).toHaveCount(2)

    const snapshot = await page.evaluate(async () => (await fetch('/api' + location.pathname)).json())
    const reference = snapshot.review + '/' + snapshot.threads[0].thread
    review.cli('threads', 'reply', reference, '--body', 'An agent reply.')
    await expect(conversation.getByText('Agent', { exact: true })).toBeVisible()
    review.cli('threads', 'comment', snapshot.review, '--anchor', 'replicate', '--body', 'An agent comment.')
    await expect(page.getByRole('button', { name: 'Threads, 2 open' })).toBeVisible()

    const reader = await readerContext.newPage()
    await reader.goto(page.url())
    await reader.getByRole('textbox', { name: /Display name/ }).fill('Ana')
    await reader.getByRole('button', { name: 'Save name', exact: true }).click()
    await prepareControls(reader)
    await reader.getByRole('button', { name: 'Threads, 2 open' }).click()
    await reader.getByRole('button', { name: /An agent comment/i }).click()
    await expect(reader.getByRole('article').getByText('Agent', { exact: true })).toBeVisible()
    await reader.getByRole('button', { name: 'Back to inbox' }).click()
    await reader.getByRole('button', { name: /Where do we check whether it is safe to switch traffic/ }).click()
    await expect(reader.getByRole('textbox', { name: 'Reply' })).toHaveCount(0)
    const readerConversation = reader.getByRole('article', { name: 'Conversation' })
    await expect(readerConversation).toBeVisible()
    const readerBefore = await readerConversation.boundingBox()
    const authorBefore = await conversation.boundingBox()
    const readerStatus = reader.locator('#inbox-drawer').getByRole('status')
    const authorStatus = page.locator('#inbox-drawer').getByRole('status')
    await reader.getByRole('button', { name: 'Resolve', exact: true }).click()
    await expect(readerStatus.filter({ hasText: /^Resolved by Ana$/ })).toBeVisible()
    await expect(authorStatus.filter({ hasText: /^Resolved by Ana$/ })).toBeVisible()
    await expect.poll(() => readerConversation.boundingBox()).toEqual(readerBefore)
    await expect.poll(() => conversation.boundingBox()).toEqual(authorBefore)
    await reader.getByRole('button', { name: 'Undo' }).click()
    await expect(reader.getByRole('button', { name: 'Resolve', exact: true })).toBeVisible()
    await expect(authorStatus.filter({ hasText: /^Open$/ })).toBeVisible()
    await expect.poll(() => readerConversation.boundingBox()).toEqual(readerBefore)

    const longName = 'Beatriz Costa de Carvalho e Albuquerque de Vasconcelos e Azevedo'
    await reader.route('**/resolve', async route => {
      const first = await route.fetch({ postData: { name: longName } })
      expect(first.ok()).toBe(true)
      expect((await first.json()).changed).toBe(true)
      await route.continue()
    }, { times: 1 })
    await reader.getByRole('button', { name: 'Resolve', exact: true }).click()
    const resolution = readerStatus.filter({ hasText: 'Resolved by ' + longName })
    await expect(resolution).toBeVisible()
    await expect(resolution).toHaveAttribute('title', 'Resolved by ' + longName)
    await expect.poll(() => readerConversation.boundingBox()).toEqual(readerBefore)
    await expect(reader.getByRole('button', { name: 'Undo' })).toHaveCount(0)

    await reader.reload()
    await expect(reader.getByRole('status').filter({ hasText: /^Ready$/ })).toBeAttached()
    await expect(reader.getByRole('textbox', { name: /Display name/ })).toBeHidden()
    await prepareControls(reader)
    await reader.getByRole('button', { name: 'Preview options' }).click()
    await reader.getByRole('menuitem', { name: 'Close preview' }).click()
    await reader.getByRole('button', { name: 'Preview options' }).click()
    await reader.getByRole('menuitem', { name: 'Display name' }).click()
    await expect(reader.getByRole('textbox', { name: /Display name/ })).toHaveValue('Ana')
  } finally {
    await readerContext.close()
    review.dispose()
  }
})

test('retries an opted-in comment after reload and rate limiting, then hands it to a CLI watcher once', async ({ page }) => {
  const review = openReview(fixture)
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.frameLocator('iframe').getByRole('button', { name: '2. Cut over' }).click()
    const textarea = page.getByRole('textbox', { name: 'Comment' })
    const send = page.getByRole('checkbox', { name: 'Send to agent' })
    const sendLabel = page.locator('label').filter({ has: send })
    await expect(sendLabel.locator('svg.lucide-send')).toBeVisible()
    await expect(sendLabel.getByText('Send to agent', { exact: true })).toBeInViewport({ ratio: 1 })
    await expect(send).not.toBeChecked()
    await textarea.fill(comment)
    await page.keyboard.press('Tab')
    await expect(send).toBeFocused()
    await expect(send).toHaveCSS('outline-offset', '2px')
    await page.keyboard.press('Space')
    await expect(send).toBeChecked()
    await expect(send).toHaveAccessibleDescription('Queues even when no agent is watching.')

    let accepted: unknown
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route('**/threads', async route => {
      accepted = route.request().postDataJSON()
      expect(accepted).toMatchObject({ body: comment, send_to_agent: true })
      expect((await route.fetch()).ok()).toBe(true)
      await held
      await route.abort()
    }, { times: 1 })
    try {
      await page.getByRole('button', { name: 'Post and send', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Posting comment…', exact: true })).toBeDisabled()
      await expect(page.getByRole('button', { name: 'Retry comment', exact: true })).toHaveCount(0)
      await expect(send).toBeDisabled()
    } finally {
      release()
    }
    await expect(page.getByRole('alert')).toHaveText('Submission unconfirmed. Retry this comment.')
    await expect(page.getByRole('button', { name: 'Retry comment', exact: true })).toBeEnabled()
    await page.reload()
    await prepareControls(page)
    await page.getByRole('button', { name: 'Resume comment' }).click()
    await expect(send).toBeChecked()
    await expect(send).toBeDisabled()
    await expect(textarea).toHaveValue(comment)

    await page.route('**/threads', async route => {
      expect(route.request().postDataJSON()).toEqual(accepted)
      await route.fulfill({ status: 429 })
    }, { times: 1 })
    const retry = page.getByRole('button', { name: 'Retry comment', exact: true })
    await retry.click()
    await expect(page.getByRole('alert')).toHaveText('Submission unconfirmed. Retry this comment.')
    await expect(retry).toBeEnabled()
    await page.reload()
    await prepareControls(page)
    await page.getByRole('button', { name: 'Resume comment' }).click()
    await expect(textarea).toHaveValue(comment)
    await expect(send).toBeChecked()
    await expect(send).toBeDisabled()

    await page.route('**/threads', async route => {
      expect(route.request().postDataJSON()).toEqual(accepted)
      await route.continue()
    }, { times: 1 })
    await retry.click()
    await expect(page.getByRole('status').filter({ hasText: 'Comment posted and queued for an agent.' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Comment', exact: true })).toBeFocused()
    await openOnlyThread(page)
    await expect(page.getByRole('article', { name: 'Conversation' })).toContainText(comment)
    await expect(page.getByRole('button', { name: 'Resume comment' })).toHaveCount(0)

    const snapshot = await page.evaluate(async () => (await fetch('/api' + location.pathname)).json())
    expect(snapshot.threads).toHaveLength(1)
    const reference = `${snapshot.review}/${snapshot.threads[0].thread}`
    expect(JSON.parse(review.cli('threads', 'watch', snapshot.review))).toEqual({ schema_version: 1, thread: reference })
    expect(review.cli('threads', 'ack', reference)).toBe('')
  } finally {
    review.dispose()
  }
})

test('keeps a transfer local until the agent acknowledges the pending thread', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const review = openReview(fixture)
    try {
      await page.goto(review.launcher)
      await prepareControls(page)
      await page.getByRole('button', { name: 'Comment', exact: true }).click()
      await page.frameLocator('iframe').getByRole('button', { name: '2. Cut over' }).click()
      await page.getByRole('textbox', { name: 'Comment' }).fill('Check the rollback plan.')
      await page.getByRole('checkbox', { name: 'Send to agent' }).check()
      await page.getByRole('button', { name: 'Post and send', exact: true }).click()
      await expect(page.getByText('Comment posted and queued for an agent.')).toBeVisible()
      const snapshot = await page.evaluate(async () => (await fetch('/api' + location.pathname)).json())
      const reference = snapshot.review + '/' + snapshot.threads[0].thread

      await page.getByRole('button', { name: 'Preview options' }).click()
      await page.getByRole('menuitem', { name: 'Transfer review' }).click()
      const panel = page.getByRole('complementary', { name: 'Transfer review' })
      await panel.getByLabel('Hosted instance').fill(origin)
      await panel.getByRole('button', { name: 'Connect to instance' }).click()
      await panel.getByRole('checkbox').check()
      const transfer = panel.getByRole('button', { name: /^Transfer .*→$/ })
      await transfer.click()
      await expect(panel.getByRole('alert')).toContainText('scena threads ack ' + reference + ' --local')
      expect(review.cli('threads', 'ack', reference, '--local')).toBe('')
      await transfer.click()
      const link = panel.getByRole('link', { name: 'Open hosted review' })
      await expect(link).toBeVisible()
      const hosted = new URL((await link.getAttribute('href'))!)
      expect(hosted.origin).toBe(origin)
      const copy = await (await request.get(origin + '/api' + hosted.pathname)).json()
      expect(copy.threads).toMatchObject([{ body: 'Check the rollback plan.' }])
    } finally { review.dispose() }
  })
})

test('queues a standalone hosted comment for the remote CLI after explicit opt-in', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const published = await request.post(origin + '/api/publish', { data: { title: 'Delivery', html: fixture } })
    const { review_id: review } = await published.json()
    await page.goto(origin + '/reviews/' + review)
    await prepareControls(page)
    await page.locator('[data-tour="pick"]').click()
    await page.frameLocator('iframe').locator('#cutover').click()
    const delivery = page.getByRole('checkbox', { name: 'Send to agent' })
    await expect(delivery).not.toBeChecked()
    await page.getByRole('textbox', { name: 'Comment' }).fill(comment)
    await delivery.check()
    await page.getByRole('button', { name: 'Post and send', exact: true }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Comment posted and queued for an agent.' })).toBeVisible()
    await page.reload()
    await openOnlyThread(page)
    await expect(page.getByRole('article', { name: 'Conversation' })).toContainText(comment)
    const snapshot = await (await request.get(origin + '/api/reviews/' + review)).json()
    const reference = review + '/' + snapshot.threads[0].thread
    const profile = mkdtempSync(join(tmpdir(), 'scena-watcher-'))
    const cli = (...args: string[]) => execFileSync(binary, ['--remote', origin, 'threads', ...args], {
      encoding: 'utf8', timeout: 10_000, env: { ...scenaEnv, SCENA_PROFILE: profile, SCENA_CONFIG: join(profile, 'config.json') },
    })
    try {
      expect(JSON.parse(cli('watch', review))).toEqual({ schema_version: 1, thread: reference })
      expect(cli('ack', reference)).toBe('')
      expect(await (await request.post(origin + '/api/threads/' + reference + '/pending')).json()).toBe(false)
      expect(existsSync(join(profile, 'owner.json'))).toBe(false)
    } finally { rmSync(profile, { recursive: true, force: true }) }
  })
})

test('opens a Tailscale review with author or read-only access', async ({ page, browser }) => {
  test.skip(process.env.SCENA_TEST_TAILNET !== '1', 'requires an active Tailscale connection')
  const review = openReview(fixture)
  const reader = await browser.newPage()
  try {
    const id = new URL(review.launcher).pathname.split('/').at(-1)!.replace(/\.html$/, '')
    const read = JSON.parse(review.cli('tailnet', id))
    const author = JSON.parse(review.cli('tailnet', id, '--write'))
    expect(read.browser_url).toBe(read.dns_url ?? read.ip_url)
    expect(author.browser_url === (author.dns_url ?? author.ip_url)).toBe(true)
    expect(new URL(author.browser_url).hash === new URL(author.ip_url).hash).toBe(true)
    expect(read.browser_access.artifact_comment).toBe(false)
    expect(author.browser_access.artifact_comment).toBe(true)
    const readUrl: string = read.ip_url
    const authorUrl: string = author.ip_url
    expect(authorUrl.split('#')[0]).toBe(readUrl)
    expect(new URL(readUrl).hash).toBe('')

    await page.goto(authorUrl)
    await prepareControls(page)
    expect(await page.evaluate(() => window.isSecureContext)).toBe(false)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.frameLocator('iframe').getByRole('button', { name: '2. Cut over' }).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill(comment)
    await page.getByRole('checkbox', { name: 'Send to agent' }).check()
    await page.getByRole('button', { name: 'Post and send', exact: true }).click()
    await expect(page.getByText('Comment posted and queued for an agent.')).toBeVisible()
    await openOnlyThread(page)

    await page.getByRole('textbox', { name: 'Reply', exact: true }).fill('Remote reply.')
    await page.getByRole('button', { name: 'Post reply' }).click()
    await expect(page.getByText('Remote reply.', { exact: true })).toBeVisible()
    const event = JSON.parse(review.cli('threads', 'watch', id))
    expect(event.thread.startsWith(id + '/')).toBe(true)
    review.cli('threads', 'ack', event.thread)

    await reader.goto(readUrl)
    await prepareControls(reader)
    await expect(reader.getByRole('button', { name: 'Comment', exact: true })).toBeDisabled()
    await reader.getByRole('button', { name: 'Threads, 1 open' }).click()
    await expect(reader.getByText(comment)).toBeVisible()

    const endpoint = new URL('/api' + new URL(readUrl).pathname + '/threads', readUrl)
    const threadId: string = event.thread.split('/')[1]
    const origin = endpoint.origin
    const authorization = 'Bearer ' + new URL(authorUrl).hash.slice(1)
    const post = async (path: string, headers: Record<string, string>) =>
      (await reader.request.post(new URL(path, origin).href, { headers, data: {} })).status()
    expect(await post(endpoint.pathname, { Origin: origin })).toBe(403)
    expect(await post(endpoint.pathname + '/' + threadId + '/resolve', { Origin: origin })).toBe(403)
    expect(await post(endpoint.pathname, { Origin: 'http://other.test', Authorization: authorization })).toBe(403)
    const otherReview = '/api/reviews/00000000-0000-0000-0000-000000000000/threads'
    expect(await post(otherReview, { Origin: origin, Authorization: authorization })).toBe(404)
    expect(await post('/owner/stop', { Origin: origin, Authorization: authorization })).toBe(404)
  } finally {
    await reader.close()
    review.dispose()
  }
})

test('a timed-out comment stays retryable until the server rejects its stale target', async ({ page }) => {
  const review = openReview(fixture)
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.frameLocator('iframe').getByRole('button', { name: '2. Cut over' }).click()
    const draft = page.getByRole('textbox', { name: 'Comment', exact: true })
    await draft.fill(comment)
    const attempts: string[] = []
    await page.route('**/threads', route => {
      attempts.push(route.request().postDataJSON().attempt)
      return route.fulfill({ status: attempts.length === 1 ? 408 : 409 })
    })
    await page.getByRole('button', { name: 'Post comment' }).click()
    await page.getByRole('button', { name: 'Retry comment' }).click()
    await expect(page.getByRole('button', { name: 'Pick a target', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Post comment' })).toBeDisabled()
    await expect(draft).toHaveValue(comment)
    await expect(draft).toBeEditable()
    expect(attempts).toEqual([expect.any(String), attempts[0]])
  } finally {
    review.dispose()
  }
})

test('keeps a comment draft through revision changes and remeasures a scrolled preview', async ({ page }) => {
  test.setTimeout(60_000)
  const initial = fixture
    .replace('</style>', '@layer layout { @media (min-width: 1px) { nav { display: flex; gap: 8px; } } }</style>')
    .replace('</section>\n  <script>', '</section>' +
      '<div style="position:fixed;top:0;right:0;width:20px;height:20px;background:black"></div>' +
      '<div style="height:1000px"></div><button id="lower" data-scena-anchor>Lower control</button>' +
      '<div style="height:600px"></div>\n  <script>')
  const review = openReview(initial)
  try {
    await page.addInitScript(() => {
      const probe: GeometryProbe['probe'] = { pause: false, staleDelivered: false }
      ;(window as unknown as GeometryProbe).probe = probe
      window.addEventListener('message', event => {
        if (event.data === 'scena-test-stale-delivered') {
          probe.staleDelivered = true
          return
        }
        if (window === window.top || event.source !== window.parent || typeof event.data !== 'string') return
        const message = JSON.parse(event.data)
        if (message.type !== 'measure') return
        probe.latest = message
        if (!probe.pause) return
        probe.held = event.data
        event.stopImmediatePropagation()
      }, true)
    })
    await page.goto(review.launcher)
    await prepareControls(page)
    const frame = page.locator('iframe[title="Artifact preview"]')
    const preview = frame.contentFrame()
    const lower = preview.locator('#lower')
    const inspect = page.getByRole('button', { name: 'Comment', exact: true })
    await inspect.click()
    await lower.click()
    const draft = page.getByRole('textbox', { name: 'Comment', exact: true })
    await draft.fill('What happens at the bottom?')
    const oldFrame = await frame.getAttribute('src')
    writeFileSync(review.source, initial.replace('Lower control', 'Updated lower control'))
    await expect(frame).not.toHaveAttribute('src', oldFrame ?? '')
    await expect(draft).toHaveValue('What happens at the bottom?')
    await expect(page.getByRole('button', { name: 'Post comment' })).toBeDisabled()
    await page.getByRole('button', { name: 'Pick a target', exact: true }).click()
    await expect(lower).toHaveText('Updated lower control')
    await lower.click()
    await expect(draft).toHaveValue('What happens at the bottom?')
    await page.getByRole('button', { name: 'Post comment' }).click()
    await openOnlyThread(page)
    await expect(page.getByRole('article')).toContainText('What happens at the bottom?')
    await page.getByRole('button', { name: 'Close inbox' }).click()

    const pin = page.getByRole('button', { name: /^Thread 1: Updated lower control/ })
    await expect(pin).toBeVisible()
    await pin.focus()
    const originalBox = await pin.boundingBox()
    const completed = await lower.evaluate(() => {
      const probe = (window as unknown as GeometryProbe).probe
      probe.pause = true
      window.scrollTo(0, 0)
      return probe.latest
    })
    if (!completed) throw new Error('The preview did not receive its first measurement')
    await expect.poll(() => lower.evaluate(() => !!(window as unknown as GeometryProbe).probe.held)).toBe(true)
    await lower.evaluate((_, { generation, document, request, targets }) => {
      const results = targets.map(() => ({ status: 'attached', box: [130, 110, 1, 1] }))
      window.parent.postMessage(JSON.stringify({ type: 'geometry', generation, document, request, results }), '*')
      window.parent.postMessage('scena-test-stale-delivered', '*')
    }, completed)
    await expect.poll(() => page.evaluate(() => (window as unknown as GeometryProbe).probe.staleDelivered)).toBe(true)
    expect(await pin.boundingBox()).toEqual(originalBox)
    await lower.evaluate(() => {
      const probe = (window as unknown as GeometryProbe).probe
      probe.pause = false
      window.dispatchEvent(new MessageEvent('message', { source: window.parent, data: probe.held }))
    })
    await expect(pin).toBeHidden()
    await expect(page.getByRole('button', { name: 'Threads, 1 open' })).toBeFocused()

    await page.getByRole('button', { name: 'Threads, 1 open' }).click()
    await page.getByRole('button', { name: /What happens at the bottom/ }).click()
    const outline = page.locator('[data-scena-attachment-outline]').first()
    await expect(outline).toBeInViewport()
    expect((await outline.boundingBox())?.width).toBeCloseTo((await lower.boundingBox())?.width ?? 0)
    await expect.poll(() => lower.evaluate(() => window.scrollY)).toBeGreaterThan(200)
    await expect(page.getByRole('status').filter({ hasText: "Couldn't locate attachment" })).toHaveCount(0)
    await page.getByRole('button', { name: 'Show on artifact' }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Attached$/ })).toBeVisible()
    await expect(pin).toBeVisible()
    await expect.poll(() => lower.evaluate(() => window.scrollY)).toBeGreaterThan(200)

    await page.getByRole('button', { name: 'Back to thread' }).click()
    await page.getByRole('button', { name: 'Replace attachment' }).click()
    await preview.getByRole('button', { name: '1. Replicate' }).click()
    await page.getByRole('button', { name: 'Confirm replacement' }).click()
    await expect(page.getByRole('heading', { name: 'Thread #1: Updated lower control' })).toBeVisible()
    await expect(page.getByText('Selected element', { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Show on artifact' }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Attached$/ })).toBeVisible()
    await expect(page.locator('[data-scena-outline]').first()).toBeInViewport()

    await page.getByRole('button', { name: 'Preview options' }).click()
    await page.getByRole('menuitem', { name: 'Close preview' }).click()
    await expect(frame).toBeHidden()
    await page.getByRole('button', { name: 'Preview options' }).click()
    await page.getByRole('menuitem', { name: 'Open preview' }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Ready$/ })).toBeAttached()
  } finally {
    review.dispose()
  }
})

test('shows full attachment text without changing the thread title after replacement', async ({ page }) => {
  const original = 'W'.repeat(40)
  const replacement = 'New attachment ' + 'M'.repeat(96)
  const review = openReview(fixture.replace('</nav>', '</nav>' +
    `<p><button id="original" data-scena-anchor>${original}</button></p>` +
    `<p><button id="replacement" data-scena-anchor>${replacement}</button></p>`))
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const preview = page.frameLocator('iframe')
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await preview.locator('#original').click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Clarify this attachment.')
    await page.getByRole('button', { name: 'Post comment', exact: true }).click()
    await openOnlyThread(page)
    const heading = page.getByRole('heading', { name: `Thread #1: ${original}` })
    const details = page.locator('#inbox-drawer details')
    const summary = details.locator('summary')
    await expect(heading).toBeVisible()
    await expect(summary).toHaveText('Original attachment')
    await summary.press('Enter')
    await expect(details.getByText(original, { exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Replace attachment' }).click()
    await preview.locator('#replacement').click()
    await page.getByRole('button', { name: 'Confirm replacement' }).click()
    await expect(heading).toBeVisible()
    await expect(summary).toContainText('Current attachment')
    await expect(summary).toContainText('New attachment')
    await expect(details.getByText(replacement, { exact: true })).toBeHidden()

    await page.setViewportSize({ width: 320, height: 650 })
    await summary.click()
    await expect(details.getByText('Original attachment', { exact: true })).toBeVisible()
    await expect(details.getByText(original, { exact: true })).toBeVisible()
    const fullReplacement = details.getByText(replacement, { exact: true })
    await expect(fullReplacement).toBeVisible()
    expect(await fullReplacement.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(
      await fullReplacement.evaluate(element => element.clientWidth))
    await expect(page.getByRole('textbox', { name: 'Reply', exact: true })).toBeInViewport({ ratio: 1 })
  } finally {
    review.dispose()
  }
})

const manyDivs = Array.from({ length: 150 }, (_, i) => `<div><span>Item ${i}</span></div>`).join('')
const embeddedFont = '@font-face { font-family: ReviewFont; src: url(data:font/woff2;base64,' +
  readFileSync(new URL('../../.agents/skills/scena/assets/taste/instrument-sans.woff2', import.meta.url)).toString('base64') +
  '); }'

for (const style of ['', `${embeddedFont} :root { --accent: blue } div { font-family: ReviewFont; color: var(--accent); }`]) {
  test(`restores a unique element among many divs with ${style ? 'embedded fonts' : 'default styles'}`, async ({ page }) => {
    const html = fixture.replace('</style>', style + '</style>').replace('</nav>', '</nav>' +
      '<div class="action">Review shipment</div>' + manyDivs)
    const review = openReview(html)
    try {
      await page.goto(review.launcher)
      await prepareControls(page)
      const frame = page.frameLocator('iframe')
      const target = frame.locator('.action').first()
      await target.evaluate(() => document.fonts.ready.then(() => {}))
      await page.locator('[data-tour="pick"]').click()
      await target.click()
      await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Check shipment.')
      await page.getByRole('button', { name: 'Post comment', exact: true }).click()
      const pin = page.locator('[data-thread-pin]')
      await expect(pin).toBeVisible()
      await page.reload()
      await prepareControls(page)
      await expect(pin).toBeVisible()
      await expect(pin).not.toHaveAccessibleName(/approximate/)
      const snapshot = await page.evaluate(async () => (await fetch('/api' + location.pathname)).json())
      const original = snapshot.threads[0].original_target
      if (style) expect(original).toMatchObject({
        incomplete: true, structure: expect.stringMatching(/^[0-9a-f]{16}$/), quote: '', before: '', after: '',
      })
      else expect(original.quote).toBe('Review shipment')
      await target.evaluate(() => window.scrollTo(0, 900))
      await expect(pin).toHaveCount(0)
      await openOnlyThread(page)
      const outline = page.locator('[data-scena-attachment-outline]').first()
      await expect(outline).toBeInViewport()
      await page.getByRole('button', { name: 'Show on artifact' }).click()
      const attached = page.getByRole('status').filter({ hasText: /^Attached$/ })
      await expect(attached).toBeVisible()
      await target.evaluate(node => node.after(node.cloneNode(true)))
      await expect(pin).toHaveCount(0)
      await expect(page.locator('[data-scena-outline]')).toHaveCount(0)
      await expect(attached).toHaveCount(0)
      await expect(page.getByText("Couldn't locate attachment")).toHaveCount(0)
      await page.getByRole('button', { name: 'Back to thread' }).click()
      await expect(outline).toHaveCount(0)
      await expect(page.getByRole('article')).toContainText('Check shipment.')
      await frame.locator('.action').last().evaluate(node => node.remove())
      await expect(pin).toBeVisible()
      await target.evaluate(node => (node as HTMLElement).hidden = true)
      await expect(pin).toHaveCount(0)
      await target.evaluate(node => (node as HTMLElement).hidden = false)
      await expect(pin).toBeVisible()
      if (style) {
        await target.evaluate(node => node.before(document.createElement('div')))
        await expect(pin).toHaveCount(0)
        await expect(outline).toHaveCount(0)
        await target.evaluate(node => node.previousElementSibling?.remove())
        await expect(pin).toBeVisible()
      }
      writeFileSync(review.source, html.replace('Review shipment', 'Different action'))
      await expect(target).toHaveText('Different action')
      await expect(pin).toHaveCount(0)
      await expect(outline).toHaveCount(0)
      const changed = await page.evaluate(async () => (await fetch('/api' + location.pathname)).json())
      expect(changed.threads[0].original_target).toEqual(original)
    } finally {
      review.dispose()
    }
  })
}

for (const { name, style, content, selector, label, approximate } of [
  { name: 'a unique structure', style: ':root { --accent: teal }', selector: '.action', label: 'Submit',
    content: '<div class="action">Submit</div>' },
  { name: 'an inline span', style: ':root { --accent: teal }', selector: '.action', label: 'Submit order',
    content: '<button class="action">Submit <span>order</span></button>' },
  { name: 'a DOM comment', style: ':root { --accent: teal }', selector: '.action', label: 'Submit order',
    content: '<button class="action">Submit<!-- --> order</button>' },
  { name: 'a subsequence of another label', style: ':root { --accent: teal }', selector: '.action', label: 'Go',
    content: '<button class="action">Go</button><button class="action">Get order</button>' },
  { name: 'a prefix of another label', style: ':root { --accent: teal }', selector: '.action', label: 'Save',
    content: '<button class="action">Save</button><button class="action">Save <span>as</span></button>' },
  { name: 'an unverifiable hidden prefix match', style: ':root { --accent: teal }', selector: '.action', label: 'Save',
    content: '<button class="action">Save</button><button class="action" hidden>Save as</button>', approximate: true },
  { name: 'a wrapped duplicate', style: ':root { --accent: teal }', selector: '.action', label: 'Pack order',
    content: '<div class="action">Pack order</div><div class="action"><span>Pack order</span></div>', approximate: true },
  { name: 'identical complete captures', style: '', selector: '.action', label: 'Pack order',
    content: '<div class="action">Pack order</div><div class="action">Pack order</div>', approximate: true },
  { name: 'an incomplete list item with context', style: '', selector: 'li', label: 'Pack order',
    content: '<ul><li>Pack order</li><li>Ship order</li></ul>' },
]) {
  test(`checks the picked label for ${name} before showing a pin`, async ({ page }) => {
    const html = `<!doctype html><style>body { margin: 40px; font: 16px system-ui } ${style}</style>${content}`
    const review = openReview(html)
    try {
      await page.goto(review.launcher)
      await prepareControls(page)
      const target = page.frameLocator('iframe').locator(selector).first()
      await page.locator('[data-tour="pick"]').click()
      await target.click()
      await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Check this action.')
      await page.getByRole('button', { name: 'Post comment', exact: true }).click()
      const pin = page.locator('[data-thread-pin]')
      await expect(pin).toBeVisible()
      await expect(pin).toHaveAccessibleName(`Thread 1: ${label}${approximate ? ', approximate location' : ''}`)
      const original = await target.evaluate(node => node.firstChild!.nodeValue!)
      const changeLabel = () => target.evaluate((node, text) => node.firstChild!.nodeValue = text,
        original.replace(/^\S+/, 'Cancel'))
      await changeLabel()
      await expect(pin).toHaveCount(0)
      await target.evaluate((node, text) => node.firstChild!.nodeValue = text, original)
      await expect(pin).toBeVisible()
      if (approximate) {
        await target.evaluate(node => node.replaceWith(node.cloneNode(true)))
        await expect(pin).toHaveCount(0)
      }
      await page.reload()
      await openOnlyThread(page)
      const outline = page.locator('[data-scena-attachment-outline]').first()
      await expect(page.getByRole('article')).toContainText('Check this action.')
      if (approximate) {
        await expect(pin).toHaveCount(0)
        await expect(outline).toHaveCount(0)
      } else {
        await expect(outline).toBeInViewport()
        await expect(pin).toBeVisible()
        await changeLabel()
        await expect(pin).toHaveCount(0)
        await expect(outline).toHaveCount(0)
      }
    } finally {
      review.dispose()
    }
  })
}

test('verifies a unique plain label in repeated controls with CSS variables', async ({ page }) => {
  const html = fixture.replace('</style>', ':root { --accent: teal } .item { color: var(--accent) }</style>')
    .replace('</nav>', '</nav><div class="item">Pack order</div><div class="item">Ship order</div>')
  const review = openReview(html)
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const items = page.frameLocator('iframe').locator('.item')
    await page.locator('[data-tour="pick"]').click()
    await items.nth(1).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Check shipping.')
    await page.getByRole('button', { name: 'Post comment', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Threads, 1 open' })).toBeVisible()
    await page.reload()
    await prepareControls(page)
    const pin = page.getByRole('button', { name: 'Thread 1: Ship order', exact: true })
    await expect(pin).toBeVisible()
    await items.first().evaluate(node => {
      node.textContent = 'Ship order'
      ;(node as HTMLElement).hidden = true
    })
    await expect(pin).toHaveCount(0)
    await items.first().evaluate(node => node.remove())
    await expect(pin).toHaveCount(0)
    await openOnlyThread(page)
    await expect(page.getByRole('article')).toContainText('Check shipping.')
    await expect(page.getByText("Couldn't locate attachment")).toHaveCount(0)
  } finally {
    review.dispose()
  }
})

test('does not export masked text to distinguish repeated elements', async ({ page }) => {
  const html = fixture.replace('</style>', ':root { --accent: teal } .item { -webkit-text-security: disc }</style>')
    .replace('</nav>', '</nav><div class="item">Private value</div><div class="item">Second value</div>')
  const review = openReview(html)
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    await page.locator('[data-tour="pick"]').click()
    await page.frameLocator('iframe').locator('.item').first().click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Check masking.')
    await page.getByRole('button', { name: 'Post comment', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Threads, 1 open' })).toBeVisible()
    const snapshot = await page.evaluate(async () => (await fetch('/api' + location.pathname)).json())
    expect(snapshot.threads[0].original_target).toMatchObject({
      incomplete: true, label: '', quote: '', before: '', after: '',
    })
    await page.reload()
    await openOnlyThread(page)
    await expect(page.getByRole('article')).toContainText('Check masking.')
    await expect(page.locator('[data-thread-pin], [data-scena-attachment-outline]')).toHaveCount(0)
  } finally {
    review.dispose()
  }
})

test('shows an approximate pin for a picked control with incomplete evidence', async ({ page }) => {
  const html = fixture.replace('</style>', '@keyframes unsupported { from { opacity: 0; } to { opacity: 1; } }</style>')
    .replace('id="cutover" data-scena-anchor', '').replace('id="replicate" data-scena-anchor', '')
  const review = openReview(html)
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const inspect = page.getByRole('button', { name: 'Comment', exact: true })
    await inspect.click()
    await expect(inspect).toHaveAttribute('aria-busy', 'false')
    await page.frameLocator('iframe[title="Artifact preview"]').getByRole('button', { name: '2. Cut over' }).click()
    await expect(page.getByRole('textbox', { name: 'Name this spot (optional)' })).toHaveCount(0)
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill(comment)
    await page.getByRole('button', { name: 'Post comment' }).click()
    await expect(page.getByRole('button', { name: 'Comment', exact: true })).toBeFocused()
    const pin = page.getByRole('button', { name: 'Thread 1: Button, approximate location' })
    await expect(pin).toBeVisible()
    await expect(pin.getByText('1', { exact: true })).toHaveCSS('border-top-style', 'dashed')
    await pin.click()
    await expect(page.getByRole('article', { name: 'Conversation' })).toContainText(comment)
    await expect(page.locator('[data-scena-attachment-outline]').first()).toBeInViewport()
    await page.getByRole('button', { name: 'Close inbox' }).click()
    await expect(page.locator('[data-scena-attachment-outline]')).toHaveCount(0)
    await page.getByRole('button', { name: 'Threads, 1 open' }).focus()
    writeFileSync(review.source, html.replace('2. Cut over', '2. Switch traffic'))
    await expect(page.frameLocator('iframe[title="Artifact preview"]').getByRole('button', { name: '2. Switch traffic' })).toBeVisible()
    await expect(pin).toBeHidden()
    await page.getByRole('button', { name: 'Threads, 1 open' }).click()
    await expect(page.getByRole('button', { name: /Where do we check whether it is safe to switch traffic/ })).toBeVisible()
  } finally {
    review.dispose()
  }
})

test('reattaches authored targets with embedded fonts and omits pins for duplicate anchors', async ({ page }) => {
  const html = readFileSync(new URL('../../tests/fixtures/the-river-returns.html', import.meta.url), 'utf8')
  const review = openReview(html)
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const preview = page.frameLocator('iframe[title="Artifact preview"]')
    const heading = preview.locator('#title')
    await expect.poll(() => heading.evaluate(node => node.ownerDocument.fonts.size)).toBeGreaterThan(0)
    const inspect = page.getByRole('button', { name: 'Comment', exact: true })
    await inspect.click()
    await expect(inspect).toHaveAttribute('aria-busy', 'false')
    await heading.click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Review the opening title.')
    await page.getByRole('button', { name: 'Post comment' }).click()
    const outline = page.locator('[data-scena-attachment-outline]').first()
    const uncertainty = page.getByRole('status').filter({ hasText: "Couldn't locate attachment" })

    await expect(page.getByRole('button', { name: 'Threads, 1 open' })).toBeVisible()
    await page.reload()
    await openOnlyThread(page)
    await expect(outline).toBeInViewport()
    await expect(uncertainty).toHaveCount(0)

    writeFileSync(review.source, html.replace('The River <em>Returns.</em>', 'The River <em>Returns Again.</em>'))
    await expect(heading).toContainText('Returns Again.')
    await expect(outline).toBeInViewport()
    await expect(uncertainty).toHaveCount(0)

    writeFileSync(review.source, html.replace('</main>', '<p data-scena-anchor="title">Duplicate target</p></main>'))
    await expect(preview.getByText('Duplicate target', { exact: true })).toBeVisible()
    await expect(outline).toHaveCount(0)
    await expect(page.locator('[data-thread-pin]')).toHaveCount(0)
    await expect(uncertainty).toHaveCount(0)
    await expect(page.getByRole('article')).toContainText('Review the opening title.')
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByText('Review the opening title.')).toBeInViewport()
    await expect(uncertainty).toHaveCount(0)
  } finally {
    review.dispose()
  }
})

test('uses an image label in the conversation and the comment in the Inbox', async ({ page }) => {
  const html = fixture.replace('</nav>', '</nav><img id="plan" data-scena-anchor alt="Plan" width="80" height="80" ' +
    'src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2280%22 height=%2280%22%3E' +
    '%3Crect width=%2280%22 height=%2280%22 fill=%22teal%22/%3E%3C/svg%3E">')
  const review = openReview(html)
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.frameLocator('iframe').getByRole('img', { name: 'Plan' }).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Give the plan more space.')
    await page.getByRole('button', { name: 'Post comment' }).click()
    await openOnlyThread(page)
    await expect(page.getByRole('heading', { name: 'Thread #1: Image' })).toHaveText('Image')
    await expect(page.getByText('Selected element', { exact: true })).toHaveCount(0)
  } finally {
    review.dispose()
  }
})

test('keeps notifications inside the expanded toolbar and its bounds stable while opening', async ({ page }) => {
  const review = openReview(fixture)
  try {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(review.launcher)
    await prepareControls(page)
    const bell = page.getByRole('button', { name: /^Notifications,/ })
    await expect(bell).toBeVisible()
    const toolbar = page.locator('.review-toolbar')
    await expect(toolbar.getByRole('button')).toHaveCount(5)
    expect(await toolbar.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))))
      .toEqual(['Collapse review controls', 'Comment', 'Threads, 0 open', 'Notifications, 0 unread', 'Preview options'])

    await page.getByRole('button', { name: 'Collapse review controls' }).click()
    await expect(bell).toBeHidden()
    await expect(toolbar.getByRole('button')).toHaveText('Review')
    await page.evaluate(() => document.documentElement.style.setProperty('--motion-reveal', '10s'))
    await page.getByRole('button', { name: 'Expand review controls' }).click()
    const bounds = await page.locator('.review-toolbar').evaluate(bar => {
      const animations = bar.getAnimations({ subtree: true })
      return [0, 500, 1500, 10000].map(time => {
        for (const animation of animations) animation.currentTime = time
        return bar.getBoundingClientRect().toJSON()
      })
    })
    for (const box of bounds) expect(box).toEqual(bounds[0])
  } finally {
    review.dispose()
  }
})

test('keeps the desktop artifact full size and live through theme changes and Inbox toggles', async ({ page }) => {
  const review = openReview(fixture.replace('</body>', '<div style="height:1200px"></div></body>'))
  try {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto(review.launcher)
    await prepareControls(page)
    const root = page.locator('html')
    const frame = page.locator('iframe[title="Artifact preview"]')
    const expand = page.getByRole('button', { name: 'Expand review controls' })
    const inspect = page.getByRole('button', { name: 'Comment', exact: true })
    const artifact = frame.contentFrame()
    const followsDark = () => artifact.locator('html').evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)
    await expect(root).toHaveAttribute('data-theme', 'light')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(root).toHaveAttribute('data-theme', 'dark')
    await expect.poll(followsDark).toBe(true)

    await artifact.locator('html').evaluate(node => { node.dataset.openArtifact = 'retained' })
    const options = page.getByRole('button', { name: 'Preview options' })
    await options.click()
    await expect(page.getByText(/^Revision [a-f0-9]{8}/)).toBeVisible()
    await page.getByRole('menuitemradio', { name: 'Light' }).click()
    await expect(root).toHaveAttribute('data-theme', 'light')
    await expect.poll(followsDark).toBe(true)
    await expect(artifact.locator('html')).toHaveAttribute('data-open-artifact', 'retained')

    const viewport = { x: 0, y: 0, width: 1440, height: 900 }
    await expect(page.getByRole('banner')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Home' })).toHaveCount(0)
    expect(await frame.boundingBox()).toEqual(viewport)
    await expect(page.getByText('Artifact preview', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Browse' })).toHaveCount(0)
    const collapse = page.getByRole('button', { name: 'Collapse review controls' })
    await collapse.click()
    await expect(expand).toBeFocused()
    await expect(page.locator('#review-toolbar-tools')).toHaveAttribute('inert', '')
    await expect.poll(async () => {
      const arrow = await expand.boundingBox()
      return arrow && [Math.round(arrow.x + arrow.width / 2), arrow.y + arrow.height]
    }).toEqual([viewport.width / 2, viewport.height])
    await expect(expand).toHaveCSS('width', '48px')
    await expect(expand).toHaveCSS('height', '44px')
    await expect(expand.locator('svg')).toHaveCSS('width', '38px')
    await expect(expand.locator('svg')).toHaveCSS('height', '18px')
    expect(await frame.boundingBox()).toEqual(viewport)
    await page.keyboard.press('Enter')
    await expect(collapse).toBeVisible()
    await expect(inspect).toBeFocused()
    const cutover = artifact.getByRole('button', { name: '2. Cut over' })
    await cutover.click()
    await inspect.click()
    await cutover.click()
    const commentPanel = page.getByRole('complementary', { name: 'Comment' })
    await expect(commentPanel).toBeVisible()
    await expect(inspect).toHaveAttribute('aria-pressed', 'true')
    expect(await frame.boundingBox()).toEqual(viewport)
    await commentPanel.getByRole('textbox', { name: 'Comment' }).fill(comment)
    await commentPanel.getByRole('button', { name: 'Post comment' }).click()
    await expect(commentPanel).toHaveCount(0)
    const pin = page.getByRole('button', { name: 'Thread 1: 2. Cut over' })
    await expect(pin).toBeVisible()
    await collapse.click()
    await expect(pin).toHaveCount(0)
    await expand.click()
    await expect(pin).toBeVisible()
    await expect(cutover).toHaveAttribute('aria-pressed', 'true')

    const artifactRoot = artifact.locator('html')
    await artifactRoot.evaluate(() => window.scrollTo(0, 100))
    const scroll = () => artifactRoot.evaluate(() => window.scrollY)
    const scrollBefore = await scroll()
    expect(scrollBefore).toBeGreaterThan(0)

    const threads = page.getByRole('button', { name: 'Threads, 1 open' })
    await threads.click()
    const inbox = page.getByRole('complementary', { name: 'Inbox' })
    await expect(inbox).toBeVisible()
    await expect(threads).toHaveAttribute('aria-expanded', 'true')
    await expect(inbox.getByRole('heading')).toHaveCSS('font-family', /Instrument Sans/)
    expect(await inbox.evaluate(panel => panel.matches(':modal'))).toBe(false)
    const panel = await inbox.boundingBox()
    if (!panel) throw new Error('The Inbox must have a layout box')
    expect(panel.x + panel.width).toBeLessThan(viewport.width)
    expect(panel.y + panel.height).toBeLessThan(viewport.height)
    expect(await frame.boundingBox()).toEqual(viewport)
    expect(await scroll()).toBe(scrollBefore)
    await expect(artifactRoot).toHaveAttribute('data-open-artifact', 'retained')

    await inbox.locator('[data-thread-row]').click()
    const conversation = page.getByRole('complementary', { name: 'Thread #1: 2. Cut over' })
    await expect(conversation.getByRole('article')).toContainText(comment)
    await expect(cutover).toHaveAttribute('aria-pressed', 'true')
    expect(await frame.boundingBox()).toEqual(viewport)
    await expect(page.locator('[data-scena-attachment-outline]').first()).toBeInViewport()
    await expect.poll(scroll).toBeLessThan(scrollBefore)
    const scrollAfterReveal = await scroll()

    await threads.click()
    await expect(conversation).toHaveCount(0)
    await expect(threads).toBeFocused()
    expect(await frame.boundingBox()).toEqual(viewport)
    expect(await scroll()).toBe(scrollAfterReveal)

    await page.reload()
    await expect(root).toHaveAttribute('data-theme', 'light')
    await expect.poll(followsDark).toBe(true)
    await expect(expand).toBeVisible()
    await expect(inspect).toHaveCount(0)
    await expect(pin).toHaveCount(0)

    const linked = new URL(page.url())
    linked.searchParams.set('threads', 'open')
    await page.goto(linked.href)
    await expect(inbox.getByRole('button', { name: 'Open 1' })).toHaveAttribute('aria-pressed', 'true')
    await expect(inbox.locator('[data-thread-row]')).toHaveText(comment)
    linked.searchParams.set('threads', 'resolved')
    await page.goto(linked.href)
    await expect(inbox.getByRole('button', { name: 'Resolved 0' })).toHaveAttribute('aria-pressed', 'true')
    await expect(inbox.getByText('No resolved threads.')).toBeVisible()
  } finally {
    review.dispose()
  }
})

test('captures a native desktop drag across inline elements', async ({ page }) => {
  const review = openReview(fixture
    .replace('</nav>', '</nav><p id="passage">Select these <strong>visible words</strong> and the rest of this ending.</p>')
    .replace('</body>', '<div style="height:1200px"></div></body>'))
  try {
    await page.addInitScript(() => {
      if (window !== window.top) return
      const probe: OutlineProbe['outlineProbe'] = {
        paused: false, dirty: 0,
        release() {
          const held = probe.held
          probe.held = undefined
          if (!held) return
          const paused = probe.paused
          probe.paused = false
          window.dispatchEvent(new MessageEvent('message', { data: held.data, origin: held.origin, source: held.source }))
          probe.paused = paused
        },
      }
      ;(window as unknown as OutlineProbe).outlineProbe = probe
      window.addEventListener('message', event => {
        if (!event.source || typeof event.data !== 'string' || !event.data.startsWith('{')) return
        const message = JSON.parse(event.data)
        if (message.type === 'geometry-dirty') probe.dirty++
        if (!probe.paused || message.type !== 'geometry') return
        probe.held = event
        event.stopImmediatePropagation()
      }, true)
    })
    await page.goto(review.launcher)
    await prepareControls(page)
    const passage = page.frameLocator('iframe').locator('#passage')
    const box = await passage.boundingBox()
    if (!box) throw new Error('Passage has no layout box')
    const width = await passage.evaluate(element => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return range.getBoundingClientRect().width
    })
    await page.mouse.move(box.x + 1, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + width - 1, box.y + box.height / 2, { steps: 10 })
    await page.mouse.up()
    await expect(page.getByRole('dialog', { name: 'Comment' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Comment on selected text' }).click()
    await expect(page.locator('[data-scena-outline]').first()).toHaveCSS('border-top-color', 'rgb(48, 121, 239)')
    const quote = 'Select these visible words and the rest of this ending.'
    await expect(page.getByText('Selected text', { exact: true })).toBeVisible()
    await expect(page.getByText(quote, { exact: true })).toBeVisible()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Clarify this passage.')
    const scrollBefore = await passage.evaluate(() => window.scrollY)
    await page.getByRole('button', { name: 'Post comment' }).click()
    await expect(page.locator('[data-scena-outline]')).toHaveCount(0)
    await page.getByRole('button', { name: 'Threads, 1 open' }).click()
    const row = page.locator('[data-thread-row]')
    await expect(row).toHaveText('Clarify this passage.')
    await row.click()
    await expect(page.getByText('Selected text', { exact: true })).toHaveCount(0)
    const title = page.getByRole('heading', { name: 'Thread #1: Select these visible words and the rest of...' })
    await expect(title).toHaveText('Select these visible words and the rest of...')
    await expect(title).toHaveCSS('white-space', 'nowrap')
    await expect(title).toHaveCSS('text-overflow', 'ellipsis')
    const outline = page.locator('[data-scena-attachment-outline]').first()
    await expect(outline).toBeVisible()
    await expect(outline).toHaveCSS('background-color', 'rgba(67, 136, 252, 0.133)')
    await expect(outline).toHaveCSS('pointer-events', 'none')
    expect(await passage.evaluate(() => window.scrollY)).toBe(scrollBefore)

    await page.evaluate(() => { (window as unknown as OutlineProbe).outlineProbe.paused = true })
    await passage.evaluate(() => window.scrollTo(0, 8))
    await expect(outline).toHaveCount(0)
    const held = () => page.evaluate(() => Boolean((window as unknown as OutlineProbe).outlineProbe.held))
    await expect.poll(held).toBe(true)
    const dirtyCount = await page.evaluate(() => (window as unknown as OutlineProbe).outlineProbe.dirty)
    await passage.evaluate(() => window.scrollTo(0, 34))
    await expect.poll(() => page.evaluate(() => (window as unknown as OutlineProbe).outlineProbe.dirty))
      .toBeGreaterThan(dirtyCount)
    await page.evaluate(() => { (window as unknown as OutlineProbe).outlineProbe.release() })
    await expect.poll(held).toBe(true)
    await expect(outline).toHaveCount(0)
    await page.evaluate(() => {
      const probe = (window as unknown as OutlineProbe).outlineProbe
      probe.paused = false
      probe.release()
    })
    const frameBox = await page.locator('iframe').boundingBox()
    const rangeTop = await passage.evaluate(element => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return range.getBoundingClientRect().top
    })
    await expect(outline).toBeVisible()
    expect((await outline.boundingBox())?.y).toBeCloseTo((frameBox?.y ?? 0) + rangeTop, 0)
    await passage.evaluate(() => window.scrollTo(0, 0))
    const cutover = page.frameLocator('iframe').getByRole('button', { name: '2. Cut over' })
    await cutover.click()
    await expect(cutover).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Close inbox' }).click()
    await expect(outline).toHaveCount(0)
  } finally {
    review.dispose()
  }
})

test('places a pin on the exposed part of an authored target', async ({ page }) => {
  const review = openReview(fixture.replace('</nav>', '</nav>' +
    '<div style="position:relative;width:380px;height:68px">' +
    '<button id="wide" data-scena-anchor style="position:absolute;left:80px;top:10px;width:240px;height:44px">' +
    '<span style="position:absolute;left:146px;top:11px">Wide target</span></button>' +
    '<div id="sidebar" style="position:absolute;left:0;top:0;width:185px;height:68px;background:black"></div></div>'))
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const preview = page.frameLocator('iframe')
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await preview.getByText('Wide target', { exact: true }).click()
    await page.getByRole('textbox', { name: 'Comment' }).fill('Keep the exposed action reachable.')
    await page.getByRole('button', { name: 'Post comment' }).click()
    await expect(page.getByRole('button', { name: 'Comment', exact: true })).toBeFocused()
    const pin = page.getByRole('button', { name: 'Thread 1: Wide target' })
    await expect(pin).toBeVisible()
    const marker = await pin.boundingBox()
    const sidebar = await preview.locator('#sidebar').boundingBox()
    if (!marker || !sidebar) throw new Error('Pin and sidebar must have layout boxes')
    expect(marker.x + marker.width / 2).toBeGreaterThanOrEqual(sidebar.x + sidebar.width)
  } finally {
    review.dispose()
  }
})

for (const { name, html, selector, quote } of [
  {
    name: 'an unused CSS variable',
    html: fixture.replace('</style>', ':root { --unused: 1; }</style>'),
    selector: '#replication',
    quote: 'Replicate traffic',
  },
  {
    name: 'unrelated letter spacing',
    html: fixture.replace('</style>', 'nav { letter-spacing: 1px; }</style>'),
    selector: '#replication',
    quote: 'Replicate traffic',
  },
  {
    name: 'a long list with an embedded font',
    html: fixture.replace('</style>', embeddedFont + 'div { font-family: ReviewFont; }</style>')
      .replace('</nav>', '</nav><div id="notice">Review shipment</div>' + manyDivs),
    selector: '#notice',
    quote: 'Review shipment',
  },
  {
    name: 'an unrelated embedded font',
    html: fixture.replace('</style>', '@font-face { font-family: Custom; src: url(data:font/woff2;base64,' +
      readFileSync(new URL('../../.agents/skills/scena/assets/taste/instrument-sans.woff2', import.meta.url)).toString('base64') +
      '); } h1 { font-family: Custom; }</style>'),
    selector: '#replication',
    quote: 'Replicate traffic',
  },
  {
    name: 'the document starter',
    html: readFileSync(new URL('../../.agents/skills/scena/assets/document/index.html', import.meta.url), 'utf8'),
    selector: 'header p',
    quote: 'Start with 5% of live traffic',
  },
  {
    name: 'the interactive starter',
    html: readFileSync(new URL('../../.agents/skills/scena/assets/interactive/index.html', import.meta.url), 'utf8'),
    selector: 'header p',
    quote: 'Rehearse the rollout',
  },
  {
    name: 'a document starter table cell',
    html: readFileSync(new URL('../../.agents/skills/scena/assets/document/index.html', import.meta.url), 'utf8'),
    selector: 'tbody tr:first-child td:last-child',
    quote: 'Observe both metrics',
  },
  {
    name: 'the interactive starter active step',
    html: readFileSync(new URL('../../.agents/skills/scena/assets/interactive/index.html', import.meta.url), 'utf8'),
    selector: 'li[aria-current]',
    quote: 'Canary · 5%',
  },
]) {
  test(`posts and reloads a native selection in ${name}`, async ({ page }) => {
    const review = openReview(html)
    try {
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto(review.launcher)
      await prepareControls(page)
      const frame = page.locator('iframe[title="Artifact preview"]')
      const passage = frame.contentFrame().locator(selector)
      await passage.evaluate(() => document.fonts.ready.then(() => {}))
      const bounds = (await frame.boundingBox())!
      const points = await passage.evaluate((element, quote) => {
        const node = element.firstChild!
        const offset = node.textContent!.indexOf(quote)
        if (offset < 0) throw Error('Quote is missing from the passage')
        const point = (index: number) => {
          const range = document.createRange()
          range.setStart(node, index)
          range.collapse(true)
          const rect = range.getBoundingClientRect()
          return [rect.x, rect.y + rect.height / 2] as const
        }
        return [point(offset), point(offset + quote.length)] as const
      }, quote)
      await page.mouse.move(bounds.x + points[0][0], bounds.y + points[0][1])
      await page.mouse.down()
      await page.mouse.move(bounds.x + points[1][0], bounds.y + points[1][1], { steps: 10 })
      await page.mouse.up()
      await expect.poll(() => passage.evaluate(() => window.getSelection()?.toString())).toBe(quote)
      await page.getByRole('button', { name: 'Comment on selected text', exact: true }).click()
      await expect(page.getByText(quote, { exact: true })).toBeVisible()
      await expect(page.locator('[data-scena-outline]')).toHaveCount(1)
      await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Check this statement.')
      await page.getByRole('button', { name: 'Post comment', exact: true }).click()
      await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toHaveCount(0)
      const pin = page.getByRole('button', { name: `Thread 1: ${quote}`, exact: true })
      await expect(pin).toBeVisible()
      await page.reload()
      await openOnlyThread(page)
      await expect(page.getByRole('heading', { name: `Thread #1: ${quote}` })).toBeVisible()
      await expect(page.getByText('Check this statement.', { exact: true })).toBeVisible()
      await expect(page.getByRole('status').filter({ hasText: "Couldn't locate attachment" })).toHaveCount(0)
      await expect(page.locator('[data-scena-attachment-outline]').first()).toBeInViewport()
      await expect(pin).toBeVisible()
    } finally {
      review.dispose()
    }
  })
}

const wrappedParagraph = 'Review this ordinary paragraph with several sentences and a variety of words. '.repeat(5) +
  'The final sentence contains a unique passage for feedback.'

for (const embedded of [false, true]) {
  const fontStyle = embedded ? '<style>@font-face { font-family: ReviewFont; src: url(data:font/woff2;base64,' +
    readFileSync(new URL('../../.agents/skills/scena/assets/taste/instrument-sans.woff2', import.meta.url)).toString('base64') +
    '); } body { font-family: ReviewFont; }</style>' : ''
  const fontName = embedded ? 'an embedded font' : 'a default font'
  const intro = '<p id="intro">Select part of this sentence and click Comment.</p>'
  const italic = '<p><em id="italic">A few italic words on a line.</em></p>'
  const wrapped = `<p id="wrapped" style="width: 440px">${wrappedParagraph}</p>`
  const accents = '<p id="accents">A decomposed e\u0301 accent appears here.</p>'
  for (const { name, html, selector, quote } of [
    { name: 'beside multi-word italics', html: intro + italic, selector: '#intro', quote: 'part of this sentence' },
    { name: 'inside multi-word italics', html: intro + italic, selector: '#italic', quote: 'few italic words' },
    { name: 'beside a long wrapped paragraph', html: intro + wrapped, selector: '#intro', quote: 'part of this sentence' },
    { name: 'inside a long wrapped paragraph', html: intro + wrapped, selector: '#wrapped', quote: 'unique passage' },
    { name: 'inside a long paragraph with typical line spacing', html: wrapped.replace('width: 440px', 'width: 440px; line-height: 1.2'), selector: '#wrapped', quote: 'unique passage' },
    { name: 'beside clipped unmeasurable text', html: intro + '<p style="font-variant-numeric:tabular-nums;overflow:hidden"><em>two words</em></p>',
      selector: '#intro', quote: 'part of this sentence' },
    { name: 'beside unclipped OpenType text', html: intro +
      '<p style="font-variant-numeric:tabular-nums"><em>two words</em></p>' +
      '<p style="font-feature-settings:&quot;tnum&quot;"><em>Friday 11</em></p>' +
      '<p style="font-variation-settings:&quot;wght&quot; 600"><em>Friday 22</em></p>',
      selector: '#intro', quote: 'part of this sentence' },
    { name: 'inside upright OpenType text', html: '<p id="numbers" style="font-variant-numeric:tabular-nums">Friday 11 at 11:00</p>',
      selector: '#numbers', quote: 'Friday 11' },
    { name: 'beside wrapped OpenType numbers', html: intro +
      '<p style="width:120px;font-variant-numeric:tabular-nums">11 22 33 44 55 66 77 88 99</p>' +
      '<p style="width:240px;font-variant-numeric:tabular-nums">' + '111 222 333 444 '.repeat(24) + '</p>',
      selector: '#intro', quote: 'part of this sentence' },
    { name: 'beside combining marks', html: intro + accents, selector: '#intro', quote: 'part of this sentence' },
    { name: 'inside combining marks', html: intro + accents, selector: '#accents', quote: 'decomposed e\u0301 accent' },
    { name: 'across italic inline runs', html: '<p id="mixed" style="font-size: 18px; line-height: 1.6">' +
      'Check this <strong>bold note</strong> before <em>signing off</em> today.</p>',
      selector: '#mixed', quote: 'this bold note before signing off today' },
    { name: 'across italic inline runs ending in wrapped text', html: '<p id="mixed" style="width: 420px; font-size: 18px; line-height: 1.6">' +
      'Check this <strong>bold note</strong> before <em>signing off</em> today and every day for the rest of this month and the next year.</p>',
      selector: '#mixed', quote: 'this bold note before signing off today and every day for the rest of this month' },
  ]) {
    test(`posts and reloads a selection ${name} with ${fontName}`, async ({ page }) => {
      const review = openReview(`<!doctype html><meta charset="utf-8">${fontStyle}${html}`)
      try {
        await page.goto(review.launcher)
        await prepareControls(page)
        const passage = page.frameLocator('iframe[title="Artifact preview"]').locator(selector)
        await passage.evaluate(async (element, quote) => {
          await document.fonts.ready
          const point = (offset: number) => {
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
            for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
              if (offset <= node.length) return [node, offset] as const
              offset -= node.length
            }
            throw Error('Missing selection endpoint')
          }
          const start = element.textContent!.indexOf(quote)
          if (start < 0) throw Error('Missing quote in test fixture')
          window.getSelection()!.setBaseAndExtent(...point(start + quote.length), ...point(start))
        }, quote)
        await expect.poll(() => passage.evaluate(() => window.getSelection()?.toString())).toBe(quote)
        await page.getByRole('button', { name: 'Comment on selected text' }).click()
        const field = page.getByRole('textbox', { name: 'Comment', exact: true })
        await expect(field).toBeVisible()
        await field.fill('Review this passage.')
        await page.getByRole('button', { name: 'Post comment', exact: true }).click()
        const pin = page.getByRole('button', { name: /^Thread 1:/ })
        await expect(pin).toBeVisible()
        const snapshot = await page.evaluate(async () => (await fetch('/api' + location.pathname)).json())
        expect(snapshot.threads[0].current_target).toMatchObject({ quote, incomplete: true })
        await page.reload()
        await openOnlyThread(page)
        await expect(page.locator('[data-scena-attachment-outline]').first()).toBeInViewport()
        await expect(pin).toBeVisible()
        await expect(page.getByRole('status').filter({ hasText: "Couldn't locate attachment" })).toHaveCount(0)
      } finally {
        review.dispose()
      }
    })
  }

  test(`rejects overlapping text lines locally with ${fontName}`, async ({ page }) => {
    const crowded = '<p id="crowded" style="width:420px;line-height:4px">' +
      'A normal paragraph with several different words. '.repeat(8) + '</p>'
    const review = openReview(`<!doctype html><meta charset="utf-8">${fontStyle}${intro}${crowded}`)
    try {
      await page.goto(review.launcher)
      await prepareControls(page)
      const frame = page.frameLocator('iframe[title="Artifact preview"]')
      const select = (selector: string, quote: string) => frame.locator(selector).evaluate(async (element, quote) => {
        await document.fonts.ready
        const node = element.firstChild!
        const start = node.textContent!.indexOf(quote)
        window.getSelection()!.setBaseAndExtent(node, start, node, start + quote.length)
      }, quote)
      const action = page.getByRole('button', { name: 'Comment on selected text' })
      const field = page.getByRole('textbox', { name: 'Comment', exact: true })
      await select('#crowded', 'normal paragraph')
      await action.click()
      await expect(page.getByRole('status').filter({ hasText: 'Select visible text and try again.' })).toBeVisible()
      await expect(field).toHaveCount(0)
      await select('#intro', 'part of this sentence')
      await action.click()
      await expect(field).toBeVisible()
    } finally {
      review.dispose()
    }
  })

  for (const [layout, style] of [
    ['italic', 'white-space:nowrap; font-style:italic'],
    ['wrapped', 'white-space:normal'],
  ]) test(`rejects a selection under overflowing ${layout} OpenType text with ${fontName}`, async ({ page }) => {
    const review = openReview(`<!doctype html><meta charset="utf-8">${fontStyle}${intro}
      <p id="cover" style="width:0; height:0; margin:0; pointer-events:none;
        ${style}; font-variant-numeric:tabular-nums">Friday 11 at 11:00</p>`)
    try {
      await page.goto(review.launcher)
      await prepareControls(page)
      const frame = page.frameLocator('iframe[title="Artifact preview"]')
      await frame.locator('#intro').evaluate(async element => {
        await document.fonts.ready
        const node = element.firstChild!
        const selection = window.getSelection()!
        selection.setBaseAndExtent(node, 7, node, 28)
        const rect = selection.getRangeAt(0).getBoundingClientRect()
        Object.assign(document.getElementById('cover')!.style, {
          position: 'fixed', left: rect.left + 'px', top: rect.top + 'px',
        })
      })
      const action = page.getByRole('button', { name: 'Comment on selected text' })
      const field = page.getByRole('textbox', { name: 'Comment', exact: true })
      await action.click()
      await expect(page.getByRole('status').filter({ hasText: 'Select visible text and try again.' })).toBeVisible()
      await expect(field).toHaveCount(0)
      await frame.locator('#cover').evaluate(element => { element.style.position = 'static' })
      await action.click()
      await expect(field).toBeVisible()
    } finally {
      review.dispose()
    }
  })

  test(`rejects a selection under overflowing italic paint with ${fontName}`, async ({ page }) => {
    const review = openReview(`<!doctype html><meta charset="utf-8">${fontStyle}${intro}${wrapped}${accents}`)
    try {
      await page.goto(review.launcher)
      await prepareControls(page)
      const frame = page.frameLocator('iframe[title="Artifact preview"]')
      const passage = frame.locator('#intro')
      await passage.evaluate(async element => {
        await document.fonts.ready
        const range = document.createRange()
        range.setStart(element.firstChild!, 7)
        range.setEnd(element.firstChild!, 28)
        window.getSelection()!.addRange(range)
        const rect = range.getBoundingClientRect()
        const cover = document.createElement('div')
        cover.id = 'overflowing-cover'
        cover.innerHTML = '<em>This text covers the selection.</em>'
        Object.assign(cover.style, {
          position: 'fixed', left: rect.left + 'px', top: rect.top + 'px', width: '0px',
          whiteSpace: 'nowrap', pointerEvents: 'none',
        })
        document.body.append(cover)
      })
      const action = page.getByRole('button', { name: 'Comment on selected text' })
      const field = page.getByRole('textbox', { name: 'Comment', exact: true })
      await action.click()
      await expect(page.getByRole('status').filter({ hasText: 'Select visible text and try again.' })).toBeVisible()
      await expect(field).toHaveCount(0)
      await frame.locator('#overflowing-cover').evaluate(element => element.remove())
      await action.click()
      await expect(field).toBeVisible()
    } finally {
      review.dispose()
    }
  })
}

test('recovers a legacy incomplete quote and drops its pin when runtime content becomes uncertain', async ({ page }) => {
  const html = fixture.replace('</style>', ':root { --unused: 1; }</style>')
  const review = openReview(html)
  try {
    // Simulate a target persisted by the first version of the native fallback.
    await page.route('**/threads', async route => {
      if (route.request().method() !== 'POST') return route.continue()
      const data = route.request().postDataJSON()
      await route.continue({ postData: JSON.stringify({ ...data,
        target: { ...data.target, before: '', after: '' } }) })
    })
    await page.goto(review.launcher)
    await prepareControls(page)
    const frame = page.frameLocator('iframe[title="Artifact preview"]')
    const passage = frame.locator('#replication')
    const quote = 'Replicate traffic'
    await passage.evaluate((element, quote) => {
      window.getSelection()?.setBaseAndExtent(element.firstChild!, 0, element.firstChild!, quote.length)
    }, quote)
    await page.getByRole('button', { name: 'Comment on selected text' }).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Legacy quote.')
    await page.getByRole('button', { name: 'Post comment', exact: true }).click()
    const pin = page.getByRole('button', { name: `Thread 1: ${quote}`, exact: true })
    await expect(pin).toBeVisible()
    const saved = await page.evaluate(async () => (await fetch('/api' + location.pathname)).json())
    expect(saved.threads[0].current_target).toMatchObject({ quote, incomplete: true, before: '', after: '' })
    await page.unroute('**/threads')
    await page.reload()
    await openOnlyThread(page)
    const outline = page.locator('[data-scena-attachment-outline]').first()
    const unavailable = page.getByRole('status').filter({ hasText: "Couldn't locate attachment" })
    await expect(outline).toBeVisible()
    const reference = saved.review + '/' + saved.threads[0].thread
    await expect.poll(() => JSON.parse(review.cli('threads', 'show', reference, '--json')).current_target_status).toBe('attached')

    await passage.evaluate(node => {
      const duplicate = node.cloneNode(true) as HTMLElement
      duplicate.id = 'duplicate'
      duplicate.hidden = true
      node.after(duplicate)
    })
    await expect(pin).toHaveCount(0)
    await expect(outline).toHaveCount(0)
    await expect(unavailable).toHaveCount(0)
    await frame.locator('#duplicate').evaluate(node => node.remove())
    await expect(outline).toBeVisible()

    await passage.evaluate(node => (node as HTMLElement).hidden = true)
    await expect(page.getByText('Target hidden', { exact: true })).toBeVisible()
    await expect(outline).toHaveCount(0)
    await passage.evaluate(node => (node as HTMLElement).hidden = false)
    await expect(outline).toBeVisible()

    await passage.evaluate(node => {
      const range = document.createRange()
      range.setStart(node.firstChild!, 0)
      range.setEnd(node.firstChild!, 17)
      const rect = range.getBoundingClientRect()
      const cover = document.createElement('div')
      cover.id = 'runtime-cover'
      Object.assign(cover.style, { position: 'fixed', left: rect.left + 3 + 'px',
        top: rect.top + 2 + 'px', width: '5px', height: '3px', backgroundColor: 'black', pointerEvents: 'none' })
      document.body.append(cover)
    })
    await expect(outline).toHaveCount(0)
    await expect(unavailable).toHaveCount(0)
    await frame.locator('#runtime-cover').evaluate(node => node.remove())
    await expect(outline).toBeVisible()

    await passage.evaluate(node => node.textContent = 'Changed traffic to the new service.')
    await expect(outline).toHaveCount(0)
    await expect(pin).toHaveCount(0)
    await passage.evaluate(node => node.textContent = 'Replicate traffic to the new service.')
    await expect(outline).toBeVisible()

    writeFileSync(review.source, html.replace('<h1>Service migration</h1>', '<h1>Service migration revised</h1>'))
    await expect(frame.getByRole('heading', { name: 'Service migration revised' })).toBeVisible()
    await expect(unavailable).toHaveCount(0)
    await expect(outline).toHaveCount(0)
  } finally {
    review.dispose()
  }
})

test('checks outer context from a previously incomplete automatic range', async ({ page }) => {
  const review = openReview(fixture)
  try {
    await page.route('**/threads', async route => {
      if (route.request().method() !== 'POST') return route.continue()
      const data = route.request().postDataJSON()
      await route.continue({ postData: JSON.stringify({ ...data,
        target: { ...data.target, incomplete: true } }) })
    })
    await page.goto(review.launcher)
    await prepareControls(page)
    const frame = page.frameLocator('iframe[title="Artifact preview"]')
    await frame.locator('#replication').evaluate(node =>
      window.getSelection()?.setBaseAndExtent(node.firstChild!, 0, node.firstChild!, 17))
    await page.getByRole('button', { name: 'Comment on selected text' }).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Legacy outer context.')
    await page.getByRole('button', { name: 'Post comment', exact: true }).click()
    const pin = page.getByRole('button', { name: 'Thread 1: Replicate traffic', exact: true })
    await expect(pin).toBeVisible()
    const snapshot = await page.evaluate(async () => (await fetch('/api' + location.pathname)).json())
    expect(snapshot.threads[0].current_target).toMatchObject({ incomplete: true, context: {
      before: 'Service migration 1. Replicate 2. Cut over', after: ''
    } })
    await openOnlyThread(page)
    await expect(page.locator('[data-scena-attachment-outline]').first()).toBeVisible()
    writeFileSync(review.source, fixture.replace('<h1>Service migration</h1>', '<h1>Service migration revised</h1>'))
    await expect(frame.getByRole('heading', { name: 'Service migration revised' })).toBeVisible()
    await expect(page.getByRole('article')).toContainText('Legacy outer context.')
    await expect(pin).toHaveCount(0)
    await expect(page.locator('[data-scena-attachment-outline]')).toHaveCount(0)
  } finally {
    review.dispose()
  }
})

test('uses verified quote context to disambiguate an attachment after a source revision', async ({ page }) => {
  const original = '<section id="replication">Replicate traffic to the new service.</section>'
  const duplicate = '<section id="duplicate">Replicate traffic for another service.</section>'
  const html = fixture.replace('</style>', ':root { --unused: 1; }</style>').replace(original, original + duplicate)
  const review = openReview(html)
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const frame = page.frameLocator('iframe[title="Artifact preview"]')
    const passage = frame.locator('#replication')
    await passage.evaluate(node => window.getSelection()?.setBaseAndExtent(node.firstChild!, 0, node.firstChild!, 17))
    await page.getByRole('button', { name: 'Comment on selected text' }).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Contextual quote.')
    await page.getByRole('button', { name: 'Post comment', exact: true }).click()
    const pin = page.getByRole('button', { name: 'Thread 1: Replicate traffic', exact: true })
    await expect(pin).toBeVisible()
    const snapshot = await page.evaluate(async () => (await fetch('/api' + location.pathname)).json())
    expect(snapshot.threads[0].current_target).toMatchObject({ incomplete: true, after: 'to the new service.' })
    await openOnlyThread(page)
    const outline = page.locator('[data-scena-attachment-outline]').first()
    const unavailable = page.getByRole('status').filter({ hasText: "Couldn't locate attachment" })
    await expect(outline).toBeVisible()

    writeFileSync(review.source, html.replace(original + duplicate, duplicate + original))
    await expect.poll(() => passage.evaluate(node => node.previousElementSibling?.id)).toBe('duplicate')
    await expect(outline).toBeVisible()
    await expect.poll(async () => Math.abs((await outline.boundingBox())!.y - (await passage.boundingBox())!.y)).toBeLessThan(8)
    await expect(unavailable).toHaveCount(0)
    expect(JSON.parse(review.cli('threads', 'show', snapshot.review + '/' + snapshot.threads[0].thread, '--json')).current_target_status).toBe('attached')
    await page.getByRole('button', { name: 'Show on artifact' }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Attached$/ })).toBeVisible()
    await expect(page.locator('[data-scena-outline]')).toBeVisible()
    await frame.locator('#duplicate').evaluate(node => node.textContent = 'Replicate traffic to the new service.')
    await expect(pin).toHaveCount(0)
    await expect(page.locator('[data-scena-outline]')).toHaveCount(0)
    await expect(unavailable).toHaveCount(0)
    await expect(page.getByRole('status').filter({ hasText: /^Attached$/ })).toHaveCount(0)

    await page.getByRole('button', { name: 'Back to thread' }).click()
    await expect(unavailable).toHaveCount(0)
    await expect(page.getByRole('article')).toContainText('Contextual quote.')
    await frame.locator('#duplicate').evaluate(node => node.textContent = 'Replicate traffic for another service.')
    await expect(outline).toBeVisible()
    await passage.evaluate(node => node.textContent = 'Changed traffic to the new service.')
    await expect(unavailable).toHaveCount(0)
    await expect(outline).toHaveCount(0)
  } finally {
    review.dispose()
  }
})

test('reveals an incomplete quote in a nested scrollport without scrolling during measurement', async ({ page }) => {
  const html = fixture.replace('</style>', ':root { --unused: 1; }</style>').replace('</body>',
    '<div id="scrollport" style="height:140px;overflow:auto;margin-top:800px">' +
    '<div style="height:500px"></div><p id="lower">Check the lower target.</p>' +
    '<div style="height:100px"></div></div></body>')
  const review = openReview(html)
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const frame = page.frameLocator('iframe[title="Artifact preview"]')
    const lower = frame.locator('#lower')
    await lower.evaluate(node => {
      node.scrollIntoView()
      window.getSelection()?.setBaseAndExtent(node.firstChild!, 0, node.firstChild!, 22)
    })
    await page.getByRole('button', { name: 'Comment on selected text' }).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Reveal this range.')
    await page.getByRole('button', { name: 'Post comment', exact: true }).click()
    const pin = page.getByRole('button', { name: 'Thread 1: Check the lower target', exact: true })
    await expect(pin).toBeVisible()
    await page.reload()
    await prepareControls(page)
    await lower.evaluate(node => {
      node.parentElement!.scrollTop = 0
      window.scrollTo(0, 0)
    })
    await expect(pin).toHaveCount(0)
    expect(await lower.evaluate(node => [window.scrollY, node.parentElement!.scrollTop])).toEqual([0, 0])
    await openOnlyThread(page)
    await expect(page.locator('[data-scena-attachment-outline]').first()).toBeInViewport()
    await expect.poll(() => lower.evaluate(node => node.parentElement!.scrollTop)).toBeGreaterThan(300)
    await expect.poll(() => lower.evaluate(() => window.scrollY)).toBeGreaterThan(200)
    await expect(pin).toBeVisible()
  } finally {
    review.dispose()
  }
})

test('reveals an automatic text range directly inside a nested scrollport', async ({ page }) => {
  const review = openReview(fixture.replace('</body>',
    '<div id="scrollport" style="height:140px;overflow:auto;margin-top:800px">' +
    '<div style="height:500px"></div>Check the lower target.' +
    '<div style="height:100px"></div></div></body>'))
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const port = page.frameLocator('iframe[title="Artifact preview"]').locator('#scrollport')
    await port.evaluate(node => {
      node.scrollIntoView()
      node.scrollTop = 500
      const text = node.childNodes[1]!
      window.getSelection()?.setBaseAndExtent(text, 0, text, 22)
    })
    await page.getByRole('button', { name: 'Comment on selected text' }).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Direct scroll range.')
    await page.getByRole('button', { name: 'Post comment', exact: true }).click()
    const pin = page.getByRole('button', { name: 'Thread 1: Check the lower target', exact: true })
    await expect(pin).toBeVisible()
    const snapshot = await page.evaluate(async () => (await fetch('/api' + location.pathname)).json())
    expect(snapshot.threads[0].current_target.incomplete).toBeUndefined()
    await page.reload()
    await prepareControls(page)
    await port.evaluate(node => { node.scrollTop = 0; window.scrollTo(0, 0) })
    await expect(pin).toHaveCount(0)
    expect(await port.evaluate(node => [window.scrollY, node.scrollTop])).toEqual([0, 0])
    await openOnlyThread(page)
    await expect(page.locator('[data-scena-attachment-outline]').first()).toBeInViewport()
    await expect.poll(() => port.evaluate(node => node.scrollTop)).toBeGreaterThan(300)
    await expect(pin).toBeVisible()
  } finally {
    review.dispose()
  }
})

test('restores a fallback multi-node quote without exporting adjacent private context', async ({ page }) => {
  const html = fixture.replace('</style>', ':root { --unused: 1; }</style>')
    .replace('</nav>', '</nav><div id="passages"><p id="first">relatório holds <strong>the key</strong>.</p>' +
      '<p id="second">Read the next line.<span aria-hidden="true">Private text.</span></p></div>')
  const review = openReview(html)
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const frame = page.frameLocator('iframe[title="Artifact preview"]')
    await frame.locator('#passages').evaluate(node => {
      const first = node.querySelector('#first')!.firstChild!
      const second = node.querySelector('#second')!.firstChild!
      window.getSelection()?.setBaseAndExtent(second, 4, first, 2)
    })
    const quote = 'latório holds the key.\n\nRead'
    await expect.poll(() => frame.locator('#passages').evaluate(() => window.getSelection()?.toString())).toBe(quote)
    await page.getByRole('button', { name: 'Comment on selected text' }).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Multi-node selection.')
    await page.getByRole('button', { name: 'Post comment', exact: true }).click()
    const pin = page.getByRole('button', { name: 'Thread 1: latório holds the key. Read', exact: true })
    await expect(pin).toBeVisible()
    const snapshot = await page.evaluate(async () => (await fetch('/api' + location.pathname)).json())
    expect(snapshot.threads[0].current_target).toMatchObject({ quote, before: 're', after: '', incomplete: true })
    expect(JSON.stringify(snapshot.threads[0])).not.toContain('Private text.')
    await page.reload()
    await openOnlyThread(page)
    await expect(page.locator('[data-scena-attachment-outline]')).toHaveCount(2)
    await expect(page.getByRole('status').filter({ hasText: "Couldn't locate attachment" })).toHaveCount(0)
  } finally {
    review.dispose()
  }
})

test('reattaches a native fallback quote selected at element boundaries', async ({ page }) => {
  const html = fixture.replace('</style>', ':root { --unused: 1; }</style>')
    .replace('</nav>', '</nav><div id="wrapper"><p id="whole">Whole selected paragraph.</p></div>')
  const review = openReview(html)
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const paragraph = page.frameLocator('iframe[title="Artifact preview"]').locator('#whole')
    await paragraph.evaluate(node => {
      const range = document.createRange()
      range.selectNode(node)
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(range)
    })
    await page.getByRole('button', { name: 'Comment on selected text' }).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Whole paragraph.')
    await page.getByRole('button', { name: 'Post comment', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Thread 1: Whole selected paragraph.', exact: true })).toBeVisible()
    await page.reload()
    await openOnlyThread(page)
    await expect(page.locator('[data-scena-attachment-outline]').first()).toBeInViewport()
    await expect(page.getByRole('status').filter({ hasText: "Couldn't locate attachment" })).toHaveCount(0)
  } finally {
    review.dispose()
  }
})

test('rejects private and occluded text in the native selection fallback', async ({ page }) => {
  const review = openReview(fixture.replace('</style>', ':root { --unused: 1; }</style>')
    .replace('Replicate traffic', 'Replicate <span aria-hidden="true">private</span> traffic'))
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const passage = page.frameLocator('iframe[title="Artifact preview"]').locator('#replication')
    const action = page.getByRole('button', { name: 'Comment on selected text', exact: true })
    const invalid = page.getByRole('status').filter({ hasText: 'Select visible text and try again.' })
    const field = page.getByRole('textbox', { name: 'Comment', exact: true })
    await passage.evaluate(node => {
      const range = document.createRange()
      range.selectNodeContents(node)
      window.getSelection()?.addRange(range)
    })
    await action.click()
    await expect(invalid).toBeVisible()
    await expect(field).toHaveCount(0)

    // Start the cover check with a fresh notice. The previous rejection
    // otherwise remains visible while a new capture request is pending.
    await page.reload()
    await prepareControls(page)
    await expect(invalid).toHaveCount(0)
    await passage.evaluate(node => {
      const range = document.createRange()
      range.setStart(node.firstChild!, 0)
      range.setEnd(node.firstChild!, 9)
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(range)
      const rect = range.getBoundingClientRect()
      const cover = document.createElement('div')
      cover.id = 'partial-cover'
      Object.assign(cover.style, {
        position: 'fixed', left: rect.left + rect.width * .2 + 'px',
        top: rect.top + rect.height * .25 + 'px', width: '5px', height: '3px',
        backgroundColor: '#000', pointerEvents: 'none',
      })
      document.body.append(cover)
    })
    await action.click()
    await expect(invalid).toBeVisible()
    await expect(field).toHaveCount(0)
    await page.frameLocator('iframe[title="Artifact preview"]').locator('#partial-cover').evaluate(node => node.remove())
    await action.click()
    await expect(page.getByText('Replicate', { exact: true })).toBeVisible()
    await expect(field).toBeVisible()
  } finally {
    review.dispose()
  }
})

test('rejects an underline that can cover text outside its range', async ({ page }) => {
  const review = openReview(fixture.replace('</style>', ':root { --unused: 1; }</style>'))
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const passage = page.frameLocator('iframe[title="Artifact preview"]').locator('#replication')
    const action = page.getByRole('button', { name: 'Comment on selected text', exact: true })
    await passage.evaluate(node => {
      const range = document.createRange()
      range.setStart(node.firstChild!, 0)
      range.setEnd(node.firstChild!, 17)
      window.getSelection()?.addRange(range)
      const rect = range.getBoundingClientRect()
      const cover = document.createElement('a')
      cover.id = 'underline-cover'
      cover.href = '#'
      cover.textContent = 'MMMMM'
      Object.assign(cover.style, {
        position: 'fixed', left: rect.left + 'px', top: rect.top - 220 + 'px',
        font: '80px Arial', color: 'black', textUnderlineOffset: '150px', pointerEvents: 'none',
      })
      document.body.append(cover)
    })
    await action.click()
    await expect(page.getByRole('status').filter({ hasText: 'Select visible text and try again.' })).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toHaveCount(0)
    await page.frameLocator('iframe[title="Artifact preview"]').locator('#underline-cover').evaluate(node => node.remove())
    await action.click()
    await expect(page.getByText('Replicate traffic', { exact: true })).toBeVisible()
  } finally {
    review.dispose()
  }
})

for (const fallback of [false, true]) {
test(`comments on partial selections and changes the target without losing the draft${fallback ? ' with CSS variables' : ''}`, async ({ page }) => {
  const html = fallback ? fixture.replace('</style>', ':root { --unused: 1; }</style>') : fixture
  const review = openReview(html.replace('</nav>', '</nav><div id="passages">' +
    '<p id="first">relatório holds <strong>the key</strong>.</p><p id="second">Read the next line.</p></div>'))
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const frame = page.locator('iframe[title="Artifact preview"]')
    const preview = frame.contentFrame()
    const first = preview.locator('#first')
    const second = preview.locator('#second')
    const cutover = preview.getByRole('button', { name: '2. Cut over' })
    const field = page.getByRole('textbox', { name: 'Comment', exact: true })
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await cutover.click()
    await field.fill('An existing thread.')
    await page.getByRole('button', { name: 'Post comment', exact: true }).click()
    await expect(field).toHaveCount(0)
    const frameBox = await frame.boundingBox()
    if (!frameBox) throw new Error('Preview has no layout box')
    const point = async (passage: typeof first, offset: number) => {
      const [x, y] = await passage.evaluate((node, offset) => {
        const range = document.createRange()
        range.setStart(node.firstChild!, offset)
        range.collapse(true)
        const rect = range.getBoundingClientRect()
        return [rect.x, rect.y + rect.height / 2] as const
      }, offset)
      return [frameBox.x + x, frameBox.y + y] as const
    }
    const drag = async (start: readonly [number, number], end: readonly [number, number]) => {
      await page.mouse.move(...start)
      await page.mouse.down()
      await page.mouse.move(...end, { steps: 10 })
      await page.mouse.up()
    }
    await first.evaluate(node => document.addEventListener('copy', event => {
      node.dataset.copied = event.defaultPrevented ? '' : window.getSelection()?.toString()
    }, { once: true }))
    const start = await point(first, 2)
    await drag(start, await point(first, 6))
    await expect.poll(() => first.evaluate(() => window.getSelection()?.toString())).toBe('lató')
    await page.keyboard.press('Control+c')
    await expect(first).toHaveAttribute('data-copied', 'lató')
    await expect(field).toHaveCount(0)
    const action = page.getByRole('button', { name: 'Comment on selected text', exact: true })
    await action.focus()
    await page.keyboard.press('Control+Alt+m')
    await expect(page.getByText('lató', { exact: true })).toBeVisible()
    const outline = page.locator('[data-scena-outline]')
    await expect(outline).toHaveCount(1)
    const draftBox = await outline.boundingBox()
    await field.fill('Keep this draft.')

    const resume = page.getByRole('button', { name: 'Resume comment' })
    const close = page.getByRole('button', { name: 'Close comment draft' })
    await close.click()
    await expect(outline).toHaveCount(0)
    await resume.click()
    await expect(outline).toHaveCount(1)
    expect(await outline.boundingBox()).toEqual(draftBox)
    await expect(field).toHaveValue('Keep this draft.')
    await close.click()
    await openOnlyThread(page)
    await page.getByRole('button', { name: 'Replace attachment' }).click()
    await expect(frame).toBeFocused()
    await drag(await point(second, 0), await point(second, 4))
    await page.getByRole('button', { name: 'Use selected text', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Confirm replacement' })).toBeVisible()
    await expect(outline).toHaveCount(1)
    expect(await outline.boundingBox()).not.toEqual(draftBox)
    await page.getByRole('button', { name: 'Back to conversation' }).click()
    await resume.click()
    await expect(outline).toHaveCount(1)
    expect(await outline.boundingBox()).toEqual(draftBox)

    const change = page.getByRole('button', { name: 'Change target', exact: true })
    await change.click()
    await expect(page.getByRole('status').filter({ hasText: /^Select new text$/ })).toBeVisible()
    await expect(frame).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(field).toHaveValue('Keep this draft.')
    await expect(page.getByText('lató', { exact: true })).toBeVisible()
    await expect(outline).toHaveCount(1)
    expect(await outline.boundingBox()).toEqual(draftBox)
    await first.evaluate(node => (node.firstChild as Text).replaceData(2, 4, 'xxxx'))
    await expect(outline).toHaveCount(0)
    await expect(page.getByText('lató', { exact: true })).toBeVisible()
    await close.click()
    await resume.click()
    await expect(outline).toHaveCount(0)
    await expect(field).toHaveValue('Keep this draft.')
    await first.evaluate(node => (node.firstChild as Text).replaceData(2, 4, 'lató'))

    await change.click()
    await expect(frame).toBeFocused()
    await drag(await point(second, 4), start)
    const literal = 'latório holds the key.\n\nRead'
    await expect.poll(() => first.evaluate(() => window.getSelection()?.toString())).toBe(literal)
    await page.getByRole('button', { name: 'Comment on selected text', exact: true }).click()
    await expect(field).toHaveValue('Keep this draft.')
    await expect(page.getByText('latório holds the key. Read', { exact: true })).toBeVisible()
    await expect(page.locator('[data-scena-outline]')).toHaveCount(2)

    await change.click()
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await cutover.click()
    await expect(cutover).toHaveAttribute('aria-pressed', 'false')
    await expect(page.getByText('Selected element', { exact: true })).toBeVisible()
    await expect(field).toHaveValue('Keep this draft.')
  } finally {
    review.dispose()
  }
})
}

test('captures the exact selection when the browser collapses it while moving focus to Comment', async ({ page }) => {
  const review = openReview(fixture.replace('</nav>', '</nav><p id="passage">Check the relatório before posting.</p>'))
  try {
    await page.clock.install()
    await page.goto(review.launcher)
    await prepareControls(page)
    const frame = page.locator('iframe[title="Artifact preview"]')
    const passage = frame.contentFrame().locator('#passage')
    const action = page.getByRole('button', { name: 'Comment on selected text', exact: true })
    const select = async () => {
      await passage.click()
      await passage.evaluate(element => {
        const node = element.firstChild as Text
        const start = node.data.indexOf('lató')
        window.getSelection()?.setBaseAndExtent(node, start, node, start + 4)
      })
      await expect(frame).toBeFocused()
      await expect(action).toBeVisible()
    }
    await select()
    await passage.evaluate(() => window.getSelection()?.removeAllRanges())
    await expect(action).toHaveCount(0)

    await select()
    await action.focus()
    await expect(action).toBeFocused()
    // Model the browser collapsing the native range as focus leaves the iframe.
    await passage.evaluate(() => window.getSelection()?.removeAllRanges())
    // The existing focus-transfer grace period alone is not enough when a reader pauses.
    await page.clock.runFor(600)
    await expect(action).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByText('Selected text', { exact: true })).toBeVisible()
    await expect(page.getByText('lató', { exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Close comment draft' }).click()
    await select()
    await action.focus()
    await passage.evaluate(element => {
      window.getSelection()?.removeAllRanges()
      const node = element.firstChild as Text
      node.replaceData(node.data.indexOf('lató'), 4, 'xxxx')
    })
    await page.keyboard.press('Enter')
    await expect(action).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toHaveCount(0)
  } finally {
    review.dispose()
  }
})

test('keeps an explicit Paper quote as incomplete evidence through a source revision', async ({ page }) => {
  const html = readFileSync(new URL('../../tests/fixtures/the-river-returns.html', import.meta.url), 'utf8')
    .replace('public walk,', '<span aria-hidden="true" id="private">private text</span> public walk,')
  const review = openReview(html)
  try {
    await page.addInitScript(() => {
      if (window === window.top) return
      const probe: SelectionProbe['selectionProbe'] = { hold: false }
      ;(window as unknown as SelectionProbe).selectionProbe = probe
      window.addEventListener('message', event => {
        if (!probe.hold || event.source !== parent || typeof event.data !== 'string' ||
            JSON.parse(event.data).type !== 'capture-selection') return
        probe.hold = false
        probe.held = event
        event.stopImmediatePropagation()
      }, true)
    })
    await page.goto(review.launcher)
    await prepareControls(page)
    const frame = page.locator('iframe[title="Artifact preview"]')
    const summary = frame.contentFrame().locator('#intro-summary')
    const select = (kind: 'public' | 'private' | 'mixed' = 'public') => summary.evaluate(async (node, kind) => {
      await document.fonts.ready
      const range = document.createRange()
      if (kind === 'mixed') range.selectNodeContents(node)
      else {
        const privateText = kind === 'private'
        const text = privateText ? node.querySelector('#private')!.firstChild! : node.firstChild!
        range.setStart(text, privateText ? 0 : 7)
        range.setEnd(text, privateText ? 7 : 13)
      }
      window.getSelection()?.removeAllRanges()
      window.getSelection()?.addRange(range)
    }, kind)
    const action = page.getByRole('button', { name: 'Comment on selected text', exact: true })
    const invalid = page.getByRole('status').filter({ hasText: 'Select visible text and try again.' })
    await select('private')
    await expect(action).toHaveCount(0)
    await select('mixed')
    await action.click()
    await expect(invalid).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Comment' })).toHaveCount(0)
    await select()
    await expect(action).toBeVisible()
    await summary.evaluate(() => { (window as unknown as SelectionProbe).selectionProbe.hold = true })
    await action.click()
    await expect.poll(() => summary.evaluate(() => !!(window as unknown as SelectionProbe).selectionProbe.held)).toBe(true)
    await summary.evaluate(() => {
      const { held } = (window as unknown as SelectionProbe).selectionProbe
      window.getSelection()?.removeAllRanges()
      if (held) window.dispatchEvent(new MessageEvent('message', { data: held.data, source: held.source }))
    })
    await expect(action).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: 'Comment' })).toHaveCount(0)

    await select()
    await expect(action).toBeVisible()
    const oldFrame = await frame.getAttribute('src')
    writeFileSync(review.source, html.replace('closed stretch', 'closed edge'))
    await expect(frame).not.toHaveAttribute('src', oldFrame ?? '')
    await expect(action).toHaveCount(0)
    await expect(summary).toContainText('closed edge')
    await expect(page.getByRole('textbox', { name: 'Comment' })).toHaveCount(0)

    await select()
    await action.click()
    await expect(page.getByText('closed', { exact: true })).toBeVisible()
    await expect(page.locator('[data-scena-outline]')).toHaveCount(1)
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Confirm access.')
    await page.getByRole('button', { name: 'Post comment', exact: true }).click()
    await openOnlyThread(page)
    await expect(page.getByRole('heading', { name: 'Thread #1: closed' })).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: "Couldn't locate attachment" })).toHaveCount(0)
    await expect(page.locator('[data-scena-attachment-outline]').first()).toBeInViewport()
  } finally {
    review.dispose()
  }
})

test('rejects an embedded-font selection that a thin cover partially obscures', async ({ page }) => {
  const review = openReview(readFileSync(new URL('../../tests/fixtures/the-river-returns.html', import.meta.url), 'utf8'))
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const preview = page.frameLocator('iframe[title="Artifact preview"]')
    await preview.locator('#intro-summary').evaluate(async node => {
      await document.fonts.ready
      const range = document.createRange()
      range.setStart(node.firstChild!, 7)
      range.setEnd(node.firstChild!, 13)
      window.getSelection()?.addRange(range)
      const rect = range.getBoundingClientRect()
      const cover = document.createElement('div')
      cover.id = 'partial-cover'
      // Overlap the word above the centerline used by point sampling.
      Object.assign(cover.style, {
        position: 'fixed', left: rect.left + rect.width * .2 + 'px',
        top: rect.top + rect.height * .25 + 'px', width: '5px', height: '3px',
        backgroundColor: '#000', pointerEvents: 'none',
      })
      document.body.append(cover)
    })
    const action = page.getByRole('button', { name: 'Comment on selected text', exact: true })
    await action.click()
    await expect(page.getByRole('status').filter({ hasText: 'Select visible text and try again.' })).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toHaveCount(0)
    await preview.locator('#partial-cover').evaluate(node => node.remove())
    await action.click()
    await expect(page.getByText('closed', { exact: true })).toBeVisible()
  } finally {
    review.dispose()
  }
})

test('rejects an embedded-font selection that a generated outline partially covers', async ({ page }) => {
  const html = readFileSync(new URL('../../tests/fixtures/the-river-returns.html', import.meta.url), 'utf8')
    .replace('</style>', '#generated-cover { margin-inline-start: 4px; }' +
      '#generated-cover::before { content: ""; padding-inline: 1px; outline: 12px solid black; }</style>')
    .replace('closed stretch', 'closed<span id="generated-cover"></span> stretch')
  const review = openReview(html)
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const preview = page.frameLocator('iframe[title="Artifact preview"]')
    const { gap, coverWidth } = await preview.locator('#intro-summary').evaluate(async node => {
      await document.fonts.ready
      const range = document.createRange()
      range.setStart(node.firstChild!, 7)
      range.setEnd(node.firstChild!, 13)
      window.getSelection()?.addRange(range)
      const cover = node.querySelector('#generated-cover')!.getBoundingClientRect()
      return { gap: cover.left - range.getBoundingClientRect().right, coverWidth: cover.width }
    })
    expect(coverWidth).toBeGreaterThan(0)
    expect(gap).toBeGreaterThanOrEqual(0)
    expect(gap).toBeLessThan(12)
    const action = page.getByRole('button', { name: 'Comment on selected text', exact: true })
    await action.click()
    await expect(page.getByRole('status').filter({ hasText: 'Select visible text and try again.' })).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toHaveCount(0)
    await preview.locator('#generated-cover').evaluate(node => node.remove())
    await action.click()
    await expect(page.getByText('closed', { exact: true })).toBeVisible()
  } finally {
    review.dispose()
  }
})

test('collapses after posting and reopens a focused conversation in a short drawer', async ({ page }) => {
  const review = openReview(fixture)
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.frameLocator('iframe').getByRole('heading', { name: 'Service migration' }).click()
    await page.setViewportSize({ width: 320, height: 260 })
    const draftDrawer = page.getByRole('dialog', { name: 'Comment' })
    await expect(draftDrawer).toHaveCSS('height', '208px')
    await draftDrawer.getByRole('textbox', { name: 'Comment' }).fill(comment)
    await page.keyboard.press('Tab')
    await expect(page.getByRole('checkbox', { name: 'Send to agent' })).toBeFocused()
    await page.keyboard.press('Tab')
    const post = page.getByRole('button', { name: 'Post comment' })
    await expect(post).toBeFocused()
    await expect(post).toBeInViewport({ ratio: 1 })
    await expect.poll(() => page.locator('#inbox-drawer').evaluate(drawer => drawer.scrollTop)).toBeGreaterThan(0)

    await page.keyboard.press('Enter')
    await expect(page.getByRole('status').filter({ hasText: /^Comment posted\.$/ })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Expand review controls' })).toBeFocused()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await openOnlyThread(page)
    const drawer = page.getByRole('dialog', { name: 'Thread #1: Service migration' })
    const heading = drawer.getByRole('heading', { name: 'Thread #1: Service migration' })
    await expect(heading).toBeFocused()
    await expect(heading).toBeInViewport({ ratio: 1 })
    await expect(drawer.getByRole('button', { name: 'Back to inbox' })).toBeInViewport({ ratio: 1 })
  } finally {
    review.dispose()
  }
})

test.describe('review tour on touch displays', () => {
  test.use({ hasTouch: true, isMobile: true })

  async function chooseTourDelivery(page: Page) {
    await skipName(page)
    await page.getByRole('button', { name: 'Start tour' }).tap()
    await page.getByRole('button', { name: 'Expand review controls' }).tap()
    await page.getByRole('button', { name: 'Comment', exact: true }).tap()
    await page.frameLocator('iframe').locator('#cutover').tap()
    const drawer = page.getByRole('dialog', { name: 'Comment', exact: true })
    await drawer.getByRole('textbox', { name: 'Comment' }).fill(comment)
    await page.getByRole('button', { name: 'Choose delivery' }).tap()
    return drawer
  }

  async function expectReachableReviewTools(page: Page, hosted: boolean) {
    const toolbar = page.locator('footer[aria-label="Review controls"]')
    const tools = toolbar.getByRole('button')
    await expect(tools).toHaveCount(hosted ? 6 : 7)
    const controls = await tools.all()
    for (const tool of controls) {
      await expect(tool).toBeInViewport({ ratio: 1 })
      const box = (await tool.boundingBox())!
      expect(box.width).toBeGreaterThanOrEqual(44)
      expect(box.height).toBeGreaterThanOrEqual(44)
      expect(await tool.evaluate(button => {
        const box = button.getBoundingClientRect()
        return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      })).toBe(true)
    }
    await toolbar.getByRole('button', { name: 'Preview options' }).tap()
    await expect(page.getByRole('menuitem', { name: 'Reload preview' })).toBeVisible()
  }

  const landscapeViewports = [{ width: 844, height: 390 }, { width: 780, height: 360 }]
  for (const viewport of [...landscapeViewports, { width: 550, height: 360 }]) {
    const targets = viewport.width === 550
      ? [{ name: 'an obscured', left: '50%', top: '55vh', initiallyObscured: true }]
      : [
        { name: 'a centered', left: '50%', top: '37vh', initiallyObscured: false },
        { name: 'an obscured', left: '75%', top: '37vh', initiallyObscured: true },
      ]
    for (const { name, left, top, initiallyObscured } of targets) {
      test(`uncovers ${name} element during the tour at ${viewport.width}px`, async ({ page }) => {
        const review = openReview(fixture.replace('</style>', `
          nav { position: fixed; top: ${top}; left: ${left}; transform: translate(-50%, -50%); display: flex; white-space: nowrap; }
          nav button { height: 44px; }
          </style>`))
        try {
          await page.setViewportSize(viewport)
          await page.goto(review.launcher)
          await skipName(page)
          await page.getByRole('button', { name: 'Start tour' }).tap()
          await page.getByRole('button', { name: 'Expand review controls' }).tap()
          await page.getByRole('button', { name: 'Comment', exact: true }).tap()
          const guide = page.getByRole('region', { name: 'Review tour' })
          await expect(guide).toContainText('Select an element')
          const target = page.frameLocator('iframe').locator('#replicate')
          await expect(target).toBeInViewport({ ratio: 1 })
          if (viewport.width === 550) {
            const scroll = await guide.evaluate(async card => {
              card.scrollTop = card.scrollHeight
              await new Promise(requestAnimationFrame)
              await new Promise(requestAnimationFrame)
              return card.scrollTop
            })
            expect(scroll).toBeGreaterThan(0)
            await guide.evaluate(card => { card.scrollTop = 0 })
          }
          const before = (await guide.boundingBox())!
          const element = (await target.boundingBox())!
          const center = { x: element.x + element.width / 2, y: element.y + element.height / 2 }
          if (initiallyObscured) {
            expect(center.x).toBeGreaterThan(before.x)
            expect(center.x).toBeLessThan(before.x + before.width)
            expect(center.y).toBeGreaterThan(before.y)
            expect(center.y).toBeLessThan(before.y + before.height)
          }
          await guide.getByRole('button', { name: 'Move tip' }).tap()
          const after = (await guide.boundingBox())!
          expect(after.x + after.width <= before.x || before.x + before.width <= after.x ||
            after.y + after.height <= before.y || before.y + before.height <= after.y).toBe(true)
          await expect(guide.getByRole('button', { name: 'Exit tour' })).toBeInViewport({ ratio: 1 })
          await target.tap()
          const drawer = page.getByRole('dialog', { name: 'Comment', exact: true })
          await expect(drawer.getByRole('textbox', { name: 'Comment' })).toBeVisible()
          await expect(guide).toContainText('Write a comment')
        } finally { review.dispose() }
      })
    }
  }

  for (const viewport of landscapeViewports) {
    test(`keeps delivery and Exit tour reachable in landscape at ${viewport.width}px`, async ({ page }) => {
      const review = openReview(fixture)
      try {
        await page.setViewportSize(viewport)
        await page.goto(review.launcher)
        const drawer = await chooseTourDelivery(page)
        const post = drawer.getByRole('button', { name: 'Post comment' })
        const guide = drawer.getByRole('region', { name: 'Review tour' })
        await expect(guide).toContainText('Choose who gets it')
        await expect(post).toBeInViewport({ ratio: 1 })
        const delivery = drawer.getByRole('checkbox', { name: 'Send to agent' })
        await expect(delivery).toBeInViewport({ ratio: 1 })
        await delivery.tap()
        await expect(delivery).toBeChecked()
        await delivery.tap()
        await expect(delivery).not.toBeChecked()
        await guide.getByRole('button', { name: 'Exit tour' }).tap()
        await expect(guide).toHaveCount(0)
        await expect(drawer.getByRole('textbox', { name: 'Comment' })).toHaveValue(comment)
        await post.tap()
        await expect(drawer).toHaveCount(0)
      } finally { review.dispose() }
    })
  }

  for (const width of [360, 390]) {
    test(`keeps every review tool reachable while picking with a saved draft at ${width}px`, async ({ page }) => {
      const review = openReview(fixture)
      try {
        await page.setViewportSize({ width, height: 844 })
        await page.goto(review.launcher)
        const drawer = await chooseTourDelivery(page)
        await page.getByRole('button', { name: 'Exit tour' }).tap()
        await drawer.getByRole('button', { name: 'Close comment draft' }).tap()
        const expand = page.getByRole('button', { name: 'Expand review controls' })
        if (await expand.isVisible()) await expand.tap()
        await page.getByRole('button', { name: 'Comment', exact: true }).tap()
        await expectReachableReviewTools(page, false)
      } finally { review.dispose() }
    })
  }

  test('opens the first conversation while the final tour step is visible', async ({ page }) => {
    const review = openReview(fixture)
    try {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(review.launcher)
      const drawer = await chooseTourDelivery(page)
      await drawer.getByRole('button', { name: 'Post comment' }).tap()
      await page.getByRole('button', { name: 'Expand review controls' }).tap()
      await page.getByRole('button', { name: 'Threads, 1 open' }).tap()
      const guide = page.getByRole('region', { name: 'Review tour' })
      await expect(guide).toContainText('Check the revision')
      const inbox = page.getByRole('dialog', { name: 'Inbox' })
      await inbox.getByRole('searchbox', { name: 'Search threads' }).tap()
      await inbox.locator('[data-thread-row]').first().tap()
      await expect(page.getByRole('dialog', { name: /^Thread #1:/ })).toBeVisible()
      await expect(guide).toContainText('Check the revision')
      await guide.getByRole('button', { name: 'Finish tour' }).tap()
    } finally { review.dispose() }
  })

  test('keeps hosted review tools reachable with a draft while picking', async ({ page, request }) => {
    await withBoard(request, async origin => {
      const response = await request.post(origin + '/api/publish', { data: { title: 'Review', html: fixture } })
      const { review_id } = await response.json()
      await page.setViewportSize({ width: 360, height: 844 })
      await page.addInitScript(() => localStorage.setItem('scena/display-name', 'Reviewer'))
      await page.goto(origin + '/reviews/' + review_id)
      await prepareControls(page)
      await page.getByRole('button', { name: 'Comment', exact: true }).tap()
      await page.frameLocator('iframe').locator('#cutover').tap()
      await page.getByRole('textbox', { name: 'Comment' }).fill(comment)
      await page.getByRole('button', { name: 'Close comment draft' }).tap()
      const expand = page.getByRole('button', { name: 'Expand review controls' })
      if (await expand.isVisible()) await expand.tap()
      await page.getByRole('button', { name: 'Comment', exact: true }).tap()
      await expectReachableReviewTools(page, true)
    })
  })
})

test.describe('touch review', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  for (const permission of ['granted', 'denied']) {
    test('recovers hidden controls with motion permission ' + permission, async ({ page }) => {
      const review = openReview(permission === 'denied'
        ? '<!doctype html><textarea style="position:fixed;inset:0;width:100%;height:100%">Edit this</textarea>'
        : fixture)
      try {
        await page.addInitScript(result => {
          Object.defineProperty(window, 'DeviceMotionEvent', { value: {
            requestPermission: async () => {
              document.documentElement.dataset.requested = 'true'
              return result
            },
          } })
        }, permission)
        await page.goto(review.launcher)
        await prepareControls(page)
        const toolbar = page.locator('.review-toolbar')
        const expand = page.getByRole('button', { name: 'Expand review controls' })
        await page.getByRole('button', { name: 'Preview options' }).tap()
        await page.getByRole('menuitem', { name: 'Hide controls', exact: true }).tap()
        const confirm = page.getByRole('dialog', { name: 'Hide controls?' })
        await expect(confirm).toContainText('Shake your phone to show or hide')
        await expect(confirm).toContainText('one second')
        await expect(page.locator('html')).not.toHaveAttribute('data-requested')
        await confirm.getByRole('button', { name: 'Hide controls' }).tap()
        await expect(page.locator('html')).toHaveAttribute('data-requested', 'true')
        await expect(toolbar).toBeHidden()
        if (permission === 'granted') {
          const shake = () => page.evaluate(async () => {
            await new Promise(resolve => setTimeout(resolve, 1400))
            for (const x of [0, 15, -12]) {
              window.dispatchEvent(Object.assign(new Event('devicemotion'), { acceleration: { x, y: 0, z: 0 } }))
              await new Promise(resolve => setTimeout(resolve, 80))
            }
          })
          await shake()
          await expect(expand).toBeVisible()
          await shake()
          await expect(toolbar).toBeHidden()
        } else await expect(page.getByText(/Motion unavailable/)).toBeVisible()
        await expect(page.locator('.identity-backdrop')).toHaveCount(0)
        const touch = await page.context().newCDPSession(page)
        await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 100, y: 150 }] })
        await expect(expand).toBeVisible()
        await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await touch.detach()
        await expand.tap()
        await page.getByRole('button', { name: 'Preview options' }).tap()
        if (permission === 'granted') await page.getByRole('menuitem', { name: 'Turn off shake controls' }).tap()
        else await expect(page.getByRole('menuitem', { name: /shake/i })).toHaveCount(0)
      } finally { review.dispose() }
    })
  }

  test('offers a native selection fallback and an accessible drawer size control', async ({ page }) => {
    const review = openReview(fixture.replace('</nav>', '</nav><p id="passage">Select <b>these words</b> on touch.</p>'))
    try {
      await page.emulateMedia({ colorScheme: 'light' })
      await page.goto(review.launcher)
      const identity = page.getByRole('dialog', { name: 'Your display name' })
      await expect(identity).toBeVisible()
      await expect(identity.getByRole('textbox')).not.toBeFocused()
      await identity.getByRole('button', { name: 'Skip' }).tap()
      await expect(identity).toHaveCount(0)
      const arrow = await page.getByRole('button', { name: 'Expand review controls' }).boundingBox()
      expect(arrow && [arrow.x + arrow.width / 2, arrow.y + arrow.height, arrow.height]).toEqual([195, 832, 48])
      const passage = page.frameLocator('iframe').locator('#passage')
      const selectPassage = () => passage.evaluate(element => {
        const range = document.createRange()
        range.selectNodeContents(element)
        window.getSelection()?.addRange(range)
      })
      const action = page.getByRole('button', { name: 'Comment on selected text', exact: true })
      const drawer = page.getByRole('dialog', { name: 'Comment' })
      await selectPassage()
      const dock = page.locator('[data-selection-placement="dock"]')
      await expect(dock).toBeVisible()
      expect((await dock.boundingBox())?.height).toBeLessThan(60)
      await action.tap()
      await expect(drawer.getByText('Selected text', { exact: true })).toBeVisible()
      await drawer.getByRole('button', { name: 'Close comment draft' }).tap()
      await expect(drawer).toHaveCount(0)
      await prepareControls(page)
      expect(await page.locator('iframe[title="Artifact preview"]').boundingBox()).toEqual({
        x: 0, y: 0, width: 390, height: 844,
      })
      await page.getByRole('button', { name: 'Preview options' }).tap()
      await expect(page.getByText(/^Revision [a-f0-9]{8}/)).toBeVisible()
      await page.getByRole('menuitemradio', { name: 'Dark' }).tap()
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
      await page.getByRole('button', { name: 'Comment', exact: true }).tap()
      const pickText = page.getByRole('button', { name: 'Pick text' })
      await pickText.tap()
      await expect(pickText).toHaveAttribute('aria-busy', 'false')
      await selectPassage()
      await expect(action).toHaveCount(1)
      await expect(page.locator('[data-selection-placement="dock"]').getByRole('button', { name: 'Comment on selected text' })).toBeVisible()
      await action.tap()
      await expect(drawer.getByRole('heading', { name: 'Comment' })).toBeFocused()
      await expect(drawer.getByRole('textbox', { name: 'Comment' })).not.toBeFocused()
      await expect(drawer).toHaveAttribute('data-size', 'medium')
      await expect(drawer).toHaveCSS('height', /^675(?:\.\d+)?px$/)
      await expect(drawer).toHaveCSS('border-radius', '14px 14px 0px 0px')
      await expect.poll(() => drawer.evaluate(element =>
        getComputedStyle(element, '::backdrop').backdropFilter)).toBe('blur(4px)')
      const fullscreen = drawer.getByRole('button', { name: 'Expand inbox' })
      await expect(fullscreen.locator('svg.lucide-maximize')).toBeVisible()
      await fullscreen.tap()
      await expect(drawer).toHaveCSS('border-radius', '0px')
      await expect(drawer).toHaveAttribute('data-size', 'expanded')
      const restore = drawer.getByRole('button', { name: 'Show less of the inbox' })
      await expect(restore).toBeVisible()
      await expect(restore.locator('svg.lucide-minimize')).toBeVisible()
      const comment = drawer.getByRole('textbox', { name: 'Comment' })
      await comment.fill('Visible review context. '.repeat(40))
      await drawer.getByRole('button', { name: 'Post comment' }).tap()
      await expect(drawer).toHaveCount(0)
      await openOnlyThread(page)
      await expect(page.getByRole('dialog')).toHaveAttribute('data-size', 'medium')
      await expect(page.locator('[data-scena-attachment-outline]').first()).toBeInViewport()

      const reply = page.getByRole('textbox', { name: 'Reply' })
      await reply.fill('Reply from a smaller visual viewport.')
      await reply.focus()
      await page.setViewportSize({ width: 390, height: 294 })
      await expect(reply).toBeInViewport()
      const post = page.getByRole('button', { name: 'Post reply' })
      await post.scrollIntoViewIfNeeded()
      await expect(post).toBeInViewport()
      await post.tap()
      await expect(page.getByRole('article')).toContainText('Reply from a smaller visual viewport.')
      await page.getByRole('button', { name: 'Show on artifact' }).tap()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await page.getByRole('button', { name: 'Back to thread' }).tap()
      await expect(page.getByRole('dialog')).toBeVisible()
    } finally {
      review.dispose()
    }
  })

  test('places one selection action by gesture and keeps it stable while focused', async ({ page }) => {
    const review = openReview(fixture.replace('</nav>', '</nav><p id="passage">Select these words.</p>'))
    try {
      await page.goto(review.launcher)
      await prepareControls(page)
      const frame = page.locator('iframe[title="Artifact preview"]')
      const passage = frame.contentFrame().locator('#passage')
      const action = page.getByRole('button', { name: 'Comment on selected text', exact: true })
      const dock = page.locator('[data-selection-placement="dock"]')
      const contextual = page.locator('[data-selection-placement="context"]')

      await passage.tap()
      await passage.evaluate(element => {
        const range = document.createRange()
        range.selectNodeContents(element)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
      })
      await expect(action).toHaveCount(1)
      await expect(dock.getByRole('button', { name: 'Comment on selected text' })).toBeVisible()
      await expect(contextual).toHaveCount(0)

      const box = await passage.boundingBox()
      if (!box) throw new Error('Passage has no layout box')
      const y = box.y + box.height / 2
      await page.mouse.move(box.x + 2, y)
      await page.mouse.down()
      await page.mouse.move(box.x + 90, y, { steps: 8 })
      await page.mouse.up()
      await expect(action).toHaveCount(1)
      await expect(contextual.getByRole('button', { name: 'Comment on selected text' })).toBeVisible()
      await expect(dock).toHaveCount(0)
      await action.focus()
      await page.setViewportSize({ width: 120, height: 844 })
      await expect(action).toBeFocused()
      await expect(contextual).toHaveCount(1)
      await action.blur()
      await expect(dock.getByRole('button', { name: 'Comment on selected text' })).toBeVisible()
      await expect(action).toHaveCount(1)
    } finally {
      review.dispose()
    }
  })
})

test('switches canvas roles when a new Tailnet link opens in the same tab', async ({ page }) => {
  test.skip(process.env.SCENA_TEST_TAILNET !== '1', 'requires an active Tailscale connection')
  const review = openReview(fixture)
  try {
    const { id } = JSON.parse(review.cli('board', 'create', 'Role switch'))
    const share = (role: string) => JSON.parse(review.cli('board', 'share', id, '--tailnet', '--role', role)).ip_url
    const editor = share('editor')
    const viewer = share('viewer')
    await page.goto(editor)
    const note = page.getByRole('button', { name: 'Text tools', exact: true })
    await expect(note).toBeEnabled()
    await page.goto(viewer)
    await expect(page.getByText('View only', { exact: true })).toBeVisible()
    await expect(note).toBeDisabled()
    expect(new URL(page.url()).hash).toBe('')
    await page.reload()
    await expect(page.getByText('View only', { exact: true })).toBeVisible()
    await expect(note).toBeDisabled()
  } finally {
    review.dispose()
  }
})

test('a Tailnet commenter tracks requests from the browser that sent them', async ({ page, browser, request }) => {
  const review = openReview(fixture)
  const other = await browser.newPage()
  try {
    const { id } = JSON.parse(review.cli('board', 'create', 'Remote design review'))
    review.cli('board', 'add', id, review.source, '--x', '0', '--y', '0')
    const owner = JSON.parse(readFileSync(join(review.profile, 'owner.json'), 'utf8')) as { port: number, token: string }
    const origin = 'http://127.0.0.1:' + owner.port
    const headers = { Authorization: 'Bearer ' + owner.token }
    const api = origin + '/api/boards/' + id
    const { version } = await (await request.get(api, { headers })).json()
    expect((await request.post(api, { headers, data: { version, put: [{
      id: 'discussion', kind: 'thread', x: 20, y: 20, w: 24, h: 24,
      messages: [{ name: 'Reviewer', text: 'Discuss the preview' }],
    }] } })).ok()).toBe(true)
    const { ip_url } = process.env.SCENA_TEST_TAILNET === '1'
      ? JSON.parse(review.cli('board', 'share', id, '--tailnet', '--role', 'commenter'))
      : await (await request.post(origin + '/owner/boards/' + id + '/tailnet?role=commenter', {
        headers, data: { ip: '127.0.0.1' },
      })).json()
    await page.goto(ip_url)
    const card = page.locator('.canvas-artifact')
    await expect(card.locator('iframe')).toBeVisible()
    await expect(card.locator('.canvas-artifact-placeholder')).toHaveCount(0)
    const revision = await card.getAttribute('data-revision')
    expect(revision).toBeTruthy()
    await card.click()
    const tools = page.getByRole('group', { name: 'Selection tools' })
    await expect(tools.getByRole('button', { name: 'Send to agent' })).toHaveCount(0)
    await tools.getByRole('button', { name: 'Comment on selection' }).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Check the heading')
    await page.getByRole('checkbox', { name: 'Send to agent' }).check()
    await expect(page.getByText('Goes to the canvas owner’s agents.')).toBeVisible()
    await page.getByRole('button', { name: 'Post and send' }).click()
    await expect(page.locator('.agent-notice').filter({ hasText: 'Waiting for agent' })).toBeVisible()
    const { requests } = JSON.parse(review.cli('board', 'requests', 'list', id))
    expect(requests).toHaveLength(1)
    const detail = JSON.parse(review.cli('board', 'requests', 'show', requests[0].request))
    expect(detail.objects).toContainEqual(expect.objectContaining({ revision }))
    expect(detail.message).toBe('Check the heading')
    await page.getByRole('button', { name: 'Close thread', exact: true }).click()
    await page.getByRole('button', { name: 'Thread 1', exact: true }).click()
    const discussion = page.getByRole('complementary', { name: /Canvas thread/ })
    await discussion.getByRole('textbox', { name: 'Reply' }).fill('Keep this heading')
    const forward = discussion.getByRole('button', { name: 'Send conversation to agent' })
    await expect(discussion.getByRole('button', { name: 'Delete thread' })).toHaveCount(0)
    await forward.click()
    await discussion.getByRole('button', { name: 'Cancel' }).click()
    await expect(forward).toBeFocused()
    await expect(discussion.getByRole('textbox', { name: 'Reply' })).toHaveValue('Keep this heading')
    await discussion.getByRole('checkbox', { name: 'Send to agent' }).check()
    const sent = page.waitForResponse(response => response.request().method() === 'POST' &&
      response.url().endsWith('/api/boards/' + id + '/requests'))
    await discussion.getByRole('button', { name: 'Post and send' }).click()
    expect((await (await sent).json()).canvas_thread).toBe('discussion')

    await page.reload()
    await page.getByRole('button', { name: 'Threads', exact: true }).click()
    const inbox = page.getByRole('complementary', { name: 'Canvas inbox' })
    const loaded = page.waitForResponse(response => response.url().endsWith('/requests/mine'))
    await inbox.getByRole('button', { name: 'Filter by agent' }).click()
    expect((await loaded).status()).toBe(200)
    await expect(inbox.getByRole('button', { name: /Discuss the preview/ })).toBeVisible()

    await expect(inbox.getByRole('button', { name: /Check the heading/ })).toBeVisible()
    review.cli('board', 'requests', 'start', requests[0].request)
    await expect(inbox.getByText('Agent working', { exact: true })).toBeVisible({ timeout: 10_000 })

    await other.goto(ip_url)
    await other.getByRole('button', { name: 'Threads', exact: true }).click()
    const otherInbox = other.getByRole('complementary', { name: 'Canvas inbox' })
    await expect(otherInbox.getByRole('button', { name: /Discuss the preview/ })).toBeVisible()
    const otherLoaded = other.waitForResponse(response => response.url().endsWith('/requests/mine'))
    await otherInbox.getByRole('button', { name: 'Filter by agent' }).click()
    expect((await otherLoaded).status()).toBe(200)
    await expect(otherInbox.getByText('No open threads.')).toBeVisible()
  } finally {
    await other.close()
    review.dispose()
  }
})

for (const layout of ['desktop', 'phone'] as const) {
  test.describe(`review deletion on ${layout}`, () => {
    if (layout === 'phone') test.use({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 568 } })
    test(`deletes review messages and confirms the whole thread on ${layout}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: layout === 'phone' ? 'dark' : 'light' })
      const review = openReview(fixture)
      try {
        await page.goto(review.launcher)
        await prepareControls(page)
        await page.locator('[data-tour="pick"]').click()
        await page.frameLocator('iframe[title="Artifact preview"]').getByRole('button', { name: '2. Cut over' }).click()
        await page.getByRole('textbox', { name: 'Comment', exact: true }).fill(comment)
        await page.getByRole('button', { name: 'Post comment', exact: true }).click()
        await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toHaveCount(0)
        await openOnlyThread(page)

        const field = page.getByRole('textbox', { name: 'Reply', exact: true })
        await field.fill('A long reply. '.repeat(150))
        await page.getByRole('button', { name: 'Post reply', exact: true }).click()
        await expect(field).toHaveValue('')
        await field.fill('Keep this reply.')
        await page.getByRole('button', { name: 'Post reply', exact: true }).click()
        const conversation = page.getByRole('article', { name: 'Conversation' })
        await expect(conversation.getByText('Keep this reply.')).toBeVisible()
        expect(await conversation.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
        const lastDelete = conversation.getByRole('button', { name: 'Delete reply' }).last()
        await lastDelete.scrollIntoViewIfNeeded()
        const scrollTop = () => conversation.evaluate(node => node.closest('.inbox-content')!.scrollTop)
        const before = await scrollTop()
        expect(before).toBeGreaterThan(0)
        if (layout === 'phone') {
          await expect(lastDelete).toHaveCSS('min-height', '44px')
          await expect(lastDelete).toHaveCSS('min-width', '44px')
          await lastDelete.tap()
        } else await lastDelete.press('Enter')
        await expect(page.getByRole('heading', { name: 'Delete message?' })).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(lastDelete).toBeFocused()
        await expect(lastDelete).toBeInViewport()
        await expect.poll(scrollTop).toBe(before)
        await expect(conversation.getByText('Keep this reply.')).toBeVisible()
        await conversation.getByRole('button', { name: 'Delete comment' }).click()
        await page.getByRole('button', { name: 'Delete message' }).click()
        await expect(conversation.getByText(comment)).toHaveCount(0)
        await expect(conversation.getByText('Message deleted')).toBeVisible()
        await expect(conversation.getByText('Keep this reply.')).toBeVisible()
        await expect(page.getByRole('button', { name: 'Resolve', exact: true })).toBeVisible()

        await page.getByRole('button', { name: 'Delete thread' }).click()
        await expect(page.getByRole('heading', { name: 'Delete thread?' })).toBeFocused()
        await expect(page.getByText('This permanently deletes 3 messages.')).toBeVisible()
        await page.getByRole('button', { name: 'Cancel', exact: true }).click()
        await expect(conversation.getByText('Keep this reply.')).toBeVisible()
        await page.getByRole('button', { name: 'Delete thread' }).click()
        await page.getByRole('button', { name: 'Delete thread', exact: true }).click()
        await expect(page.getByText('No open threads.')).toBeVisible()
        await expect(page.getByRole('heading', { name: 'Inbox' })).toBeFocused()
      } finally {
        review.dispose()
      }
    })
  })
}

test('recovers a closed or timed-out preview directly from its status', async ({ page }) => {
  const review = openReview(fixture)
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    await page.getByRole('button', { name: 'Preview options' }).click()
    await page.getByRole('menuitem', { name: 'Close preview' }).click()
    await expect(page.locator('iframe')).toHaveCount(0)
    await page.route(/generation=/, route => route.fulfill({ contentType: 'text/html', body: '<p>Offline</p>' }), { times: 1 })
    await page.getByRole('button', { name: 'Open preview' }).press('Enter')
    const retry = page.getByRole('button', { name: 'Retry preview' })
    await expect(retry).toBeVisible({ timeout: 10000 })
    await retry.click()
    await expect(page.getByRole('status').filter({ hasText: /^Ready$/ })).toBeAttached()
    await expect(retry).toHaveCount(0)
    await expect(page.frameLocator('iframe').getByRole('heading', { name: 'Service migration' })).toBeVisible()
  } finally {
    review.dispose()
  }
})

const priorities = readFileSync(new URL('../../tests/fixtures/priorities.html', import.meta.url), 'utf8')
const formDialog = (page: Page) => page.getByRole('dialog', { name: /^(Review your response|Response unconfirmed|Response saved|Review updated)$/ })

test('external access and form submission require independent approval', async ({ page, context }) => {
  const html = priorities.replace('<head>', '<head><meta name="scena:connect" content="https://api.example.org">')
    .replace('</body>', `<output id="live"></output><script>
      fetch('https://api.example.org/value', {credentials:'omit'})
        .then(response => response.text()).then(value => document.getElementById('live').textContent = value)
        .catch(() => document.getElementById('live').textContent = 'offline')
    </script></body>`)
  const review = openReview(html)
  await context.route('https://api.example.org/**', route =>
    route.fulfill({ body: 'live', headers: { 'Access-Control-Allow-Origin': '*' } }))
  try {
    review.cli('open', review.source, '--no-browser', '--allow-connect', 'https://api.example.org')
    await page.goto(review.launcher)
    await skipName(page)
    const frame = page.frameLocator('iframe[title="Artifact preview"]')
    await expect(frame.locator('#live')).toHaveText('offline')
    await allowConnections(page)
    await expect(frame.locator('#live')).toHaveText('live')
    const id = new URL(page.url()).pathname.split('/').pop()!
    const list = () => JSON.parse(review.cli('submissions', 'list', id, '--json')).submissions
    await frame.getByRole('button', { name: 'Review response' }).click()
    const dialog = formDialog(page)
    await expect(dialog).toBeVisible()
    expect(list()).toHaveLength(0)
    await dialog.getByRole('button', { name: 'Send to agent' }).click()
    await expect(dialog.getByRole('heading', { name: 'Response saved' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Done' }).click()
    expect(list()).toHaveLength(1)
    await expect(connectionButton(page, true)).toBeVisible()

    const reader = await context.newPage()
    await reader.goto(page.url())
    await skipName(reader)
    await expect(reader.frameLocator('iframe').locator('#live')).toHaveText('offline')
    await allowConnections(reader)
    await expect(reader.frameLocator('iframe').locator('#live')).toHaveText('live')
    await reader.frameLocator('iframe').getByRole('button', { name: 'Review response' }).click()
    await expect(formDialog(reader)).toHaveCount(0)
    expect(list()).toHaveLength(1)
    await reader.close()
  } finally { review.dispose() }
})

test('form submission requires confirmation and the owner CLI sees exactly the approved values', async ({ page }) => {
  const review = openReview(priorities)
  const frame = page.frameLocator('iframe[title="Artifact preview"]')
  const dialog = formDialog(page)
  const posts: string[] = []
  page.on('request', request => {
    if (request.url().endsWith('/submissions')) posts.push(request.postData()!)
  })
  try {
    await page.goto(review.launcher)
    await expect(page.getByRole('dialog', { name: 'Your display name' })).toBeVisible()
    await prepareControls(page)
    const id = new URL(page.url()).pathname.split('/').pop()!
    const list = () => JSON.parse(review.cli('submissions', 'list', id, '--json')).submissions
    const values = { items: ['recovery', 'safety'], budget: 2.5, note: '<b>check Ω</b>', enabled: false }
    await frame.getByLabel('First priority').selectOption('recovery')
    await frame.getByLabel('Time budget').fill('2.5')
    await frame.getByLabel('Note').fill(values.note)
    await frame.getByRole('checkbox').uncheck()
    const submit = frame.getByRole('button', { name: 'Review response' })
    await submit.click()
    await expect(dialog).toBeVisible()
    const [panel, preview] = await Promise.all([dialog.boundingBox(), page.locator('iframe').boundingBox()])
    expect(panel!.x + panel!.width).toBe(preview!.width - 22)
    expect(panel!.y + panel!.height).toBe(preview!.height - 84)
    await expect(dialog).not.toContainText(id)
    await expect(dialog).not.toContainText('Form · priorities')
    await expect(dialog.locator('dt')).toHaveText(['Priority order', 'Time budget (hours)', 'Note', 'Include a rollback drill'])
    await expect(dialog.getByRole('listitem')).toHaveText(['recovery', 'safety'])
    await expect(dialog.locator('dd').nth(1)).toHaveText('2.5')
    await expect(dialog.locator('dd').nth(2)).toHaveText(values.note)
    await expect(dialog.locator('dd').nth(3)).toHaveText('False')
    await expect(dialog.locator('dd b')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Edit' }).click()
    await expect(frame.getByRole('status')).toContainText('Cancelled')
    expect(posts).toHaveLength(0)
    expect(list()).toEqual([])
    await submit.click()
    await dialog.getByRole('button', { name: 'Send to agent' }).click()
    await expect(frame.getByRole('status')).toContainText('Response saved')
    expect(posts).toHaveLength(1)
    const queued = list()
    expect(queued).toHaveLength(1)
    const reference = queued[0].submission
    await expect(frame.getByRole('status')).toHaveText('Response saved for your agent.')
    await expect(dialog.getByRole('heading', { name: 'Response saved' })).toBeVisible()
    await expect(dialog).not.toContainText(reference)
    await dialog.getByRole('button', { name: 'Done' }).click()
    const { detail } = JSON.parse(review.cli('submissions', 'show', reference, '--json'))
    expect(detail.status).toBe('queued')
    expect(detail.input).toEqual(JSON.parse(posts[0]!))
    expect(detail.input).toMatchObject({ form_id: 'priorities', values })
  } finally { review.dispose() }
})

test('form submission retries the approved attempt after a lost receipt and a new revision', async ({ page }) => {
  const review = openReview(priorities)
  const frame = page.frameLocator('iframe')
  const dialog = formDialog(page)
  const posts: string[] = []
  try {
    await page.route('**/submissions', async route => {
      posts.push(route.request().postData()!)
      if (posts.length === 2) {
        return route.continue({ headers: { ...route.request().headers(), authorization: 'Bearer expired' } })
      }
      if (posts.length > 2) return route.continue()
      const response = await route.fetch()
      expect(response.status()).toBe(200)
      await route.abort()
    })
    await page.goto(review.launcher)
    await prepareControls(page)
    const id = new URL(page.url()).pathname.split('/').pop()!
    await frame.getByRole('button').click()
    await dialog.getByRole('button', { name: 'Send to agent' }).click()
    await expect(dialog.getByRole('alert')).toContainText('could not confirm')
    for (const colorScheme of ['dark', 'light'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect(dialog.getByRole('alert')).toHaveCSS('color', colorScheme === 'dark' ? 'rgb(255, 171, 150)' : 'rgb(157, 49, 34)')
    }
    const list = () => JSON.parse(review.cli('submissions', 'list', id, '--json')).submissions
    const queued = list()
    expect(queued).toHaveLength(1)
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await page.getByRole('button', { name: 'Resume response' }).click()
    await expect(dialog.getByRole('alert')).toContainText('could not confirm')
    expect(posts).toHaveLength(1)
    writeFileSync(review.source, priorities.replace('RELEASE PLAN', 'UPDATED PLAN'))
    await expect(frame.getByText('UPDATED PLAN')).toBeVisible()
    let recovering = false
    await page.route('**/api/reviews/' + id, route => recovering
      ? route.continue() : route.fulfill({ status: 500 }))
    await page.reload()
    await expect(page.getByText('Review unavailable', { exact: true })).toBeAttached()
    expect(await page.evaluate(() => sessionStorage.getItem('scena/drafts/' + location.pathname + '/submission')))
      .toContain(JSON.parse(posts[0]!).attempt)
    recovering = true
    await expect(dialog.getByRole('alert')).toContainText('could not confirm')
    expect(posts).toHaveLength(1)
    await dialog.getByRole('button', { name: 'Retry response' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Restore author access')
    await page.reload()
    await expect(dialog.getByRole('alert')).toContainText('could not confirm')
    await dialog.getByRole('button', { name: 'Retry response' }).click()
    await expect(dialog.getByRole('heading', { name: 'Response saved' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Done' }).click()
    expect(posts).toEqual([posts[0], posts[0], posts[0]])
    expect(list()).toEqual(queued)
    await expect(frame.getByRole('status')).toHaveText('')
    await expect(page.locator('iframe')).not.toBeFocused()
    await page.reload()
    await prepareControls(page)
    await expect(dialog).toHaveCount(0)
  } finally { review.dispose() }
})

test('form submission drops unconfirmed proposals on navigation and revision change', async ({ page }) => {
  const review = openReview(priorities)
  const frame = page.frameLocator('iframe')
  const dialog = formDialog(page)
  const posts: string[] = []
  page.on('request', request => { if (request.url().endsWith('/submissions')) posts.push(request.url()) })
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    await frame.getByRole('button').click()
    await expect(dialog).toBeVisible()
    await frame.locator('body').evaluate(() => location.reload())
    await expect(dialog).toHaveCount(0)
    await prepareControls(page)
    await frame.getByRole('button').click()
    await expect(dialog).toBeVisible()
    writeFileSync(review.source, priorities.replace('RELEASE PLAN', 'UPDATED PLAN'))
    await expect(frame.getByText('UPDATED PLAN')).toBeVisible()
    await expect(dialog.getByRole('heading', { name: 'Review updated' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Back to form' }).click()
    await expect(dialog).toHaveCount(0)
    expect(posts).toHaveLength(0)
  } finally { review.dispose() }
})

test('form submission keeps a copyable response in standalone HTML and a reader session', async ({ page }) => {
  const review = openReview(priorities)
  try {
    await page.goto('file://' + review.source)
    await page.getByRole('button').click()
    await expect(page.getByRole('status')).toContainText('Copy the response')
    await expect(page.locator('pre')).toContainText('Time budget: 15.5 hours')
    const { review_url } = JSON.parse(review.cli('open', '--no-browser', '--json', review.source))
    await page.goto(review_url)
    await prepareControls(page)
    const frame = page.frameLocator('iframe')
    await frame.getByRole('button').click()
    await expect(frame.getByRole('status')).toContainText('Copy the response')
    await expect(formDialog(page)).toHaveCount(0)
  } finally { review.dispose() }
})

test('local comment access follows the private launcher and rejects stale credentials', async ({ page }) => {
  const review = openReview(fixture)
  try {
    const { review_id, review_url } = JSON.parse(review.cli('open', '--no-browser', '--json', review.source))
    review.cli('default', 'set', '--remote', 'https://example.invalid')
    for (const url of [review_url, review_url + '#' + '0'.repeat(64)]) {
      await page.goto(url)
      await prepareControls(page)
      await expect(page.getByText('Read-only comments.', { exact: false })).toContainText(
        'scena open --review ' + review_id + ' --local')
      await expect(page.getByRole('button', { name: 'Comment', exact: true })).toBeDisabled()
    }
    const { browser_url } = JSON.parse(review.cli('open', '--review', review_id, '--local', '--no-browser', '--json'))
    await page.goto(browser_url)
    await prepareControls(page)
    await expect(page.getByText('Read-only comments.', { exact: false })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Comment', exact: true })).toBeEnabled()
  } finally { review.dispose() }
})

test('local canvas can draw without its launcher and comment on HTML with it', async ({ page }) => {
  const review = openReview(fixture)
  try {
    const created = JSON.parse(review.cli('board', 'create', 'Local author access'))
    const { id, board_url } = created
    expect(created.browser_url).toBe(created.launcher_url)
    const { object_id } = JSON.parse(review.cli('board', 'add', id, review.source, '--x', '0', '--y', '0', '--width', '700'))
    review.cli('default', 'set', '--remote', 'https://example.invalid')
    await page.setViewportSize({ width: 1280, height: 900 })
    for (const url of [board_url, board_url + '#' + '0'.repeat(64)]) {
      await page.goto(url)
      const card = page.locator(`[data-object="${object_id}"]`)
      await expect(card.locator('iframe')).toBeVisible()
      await expect(page.getByText('Canvas editing and comments are available.', { exact: false })).toContainText(
        'scena canvas open ' + id + ' --local')
      await expect(page.getByRole('button', { name: 'Freehand', exact: true })).toBeEnabled()
      await expect(card.getByRole('button', { name: 'Comment on artifact' })).toBeDisabled()
    }
    await page.getByRole('button', { name: 'Threads', exact: true }).click()
    const inbox = page.getByRole('complementary', { name: 'Canvas inbox' })
    await inbox.getByRole('button', { name: 'Filter by agent' }).click()
    await expect(inbox.getByText('scena canvas open ' + id + ' --local', { exact: true })).toBeVisible()
    const { browser_url } = JSON.parse(review.cli('board', 'open', id, '--local', '--no-browser'))
    await page.goto(browser_url)
    const card = page.locator(`[data-object="${object_id}"]`)
    const comment = card.getByRole('button', { name: 'Comment on artifact' })
    await expect(comment).toBeEnabled()
    await expect(page.getByText('Canvas editing and comments are available.', { exact: false })).toHaveCount(0)
    await comment.click()
    await expect(card.getByRole('button', { name: 'Select element', exact: true })).toHaveAttribute('aria-pressed', 'true')
  } finally { review.dispose() }
})

test('reuses the local HTML display name for canvas comments after reload', async ({ page }) => {
  const review = openReview(fixture)
  try {
    await page.goto(review.launcher)
    await page.getByRole('textbox', { name: 'Display name (optional)' }).fill('Ana Silva')
    await page.getByRole('button', { name: 'Save name' }).click()
    const { id, browser_url } = JSON.parse(review.cli('board', 'create', 'Identity check'))
    await page.goto(browser_url)
    await page.getByRole('button', { name: 'Comment area', exact: true }).click()
    await page.mouse.move(120, 180)
    await page.mouse.down()
    await page.mouse.move(300, 260)
    await page.mouse.up()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Check this area')
    const saved = page.waitForResponse(response => response.request().method() === 'POST' &&
      response.url().endsWith('/api/boards/' + id))
    await page.getByRole('button', { name: 'Post comment' }).click()
    expect((await saved).ok()).toBe(true)
    await page.reload()
    await page.getByRole('button', { name: 'Thread 1', exact: true }).click()
    const conversation = page.getByRole('article', { name: 'Conversation' })
    await expect(conversation.getByText('Ana Silva', { exact: true })).toHaveCount(1)
    await page.getByRole('textbox', { name: 'Reply' }).fill('Still checking')
    await page.getByRole('button', { name: 'Post reply' }).click()
    await expect(conversation.getByText('Ana Silva', { exact: true })).toHaveCount(2)
  } finally { review.dispose() }
})

test('keeps a transferred local artifact readable and skips its comment step in the canvas tour', async ({ page }) => {
  const review = openReview(fixture)
  try {
    const { review_id } = JSON.parse(review.cli('open', '--no-browser', '--json', review.source))
    review.cli('threads', 'comment', review_id, '--anchor', 'replicate', '--body', 'Existing review feedback.')
    const { id, browser_url } = JSON.parse(review.cli('board', 'create', 'Transferred review'))
    const { object_id } = JSON.parse(review.cli('board', 'add', id, review.source, '--x', '0', '--y', '0', '--width', '700'))
    await page.route(/\/api\/reviews\/[^/]+\?board=/, async route => {
      const response = await route.fetch()
      await route.fulfill({ response, json: { ...await response.json(), transfer_read_only: true } })
    })
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(browser_url)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const card = page.locator(`[data-object="${object_id}"]`)
    const guide = page.getByRole('region', { name: 'Canvas tour' })
    await expect(card.getByRole('button', { name: 'Interact with preview' })).toBeEnabled()
    await expect(card.getByRole('button', { name: 'Comment on artifact' })).toBeDisabled()
    await expect(card.getByRole('link', { name: 'Open artifact review', exact: true })).toBeVisible()

    await button('Start tour').click()
    await button('Comment area').click()
    await page.mouse.move(110, 230)
    await page.mouse.down()
    await page.mouse.move(200, 290)
    await page.mouse.up()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Independent canvas feedback.')
    await button('Post comment').click()
    await expect(guide).toContainText('Follow the conversation')
    await guide.getByRole('button', { name: 'Finish tour' }).click()
    await button('Close thread').click()

    await card.getByRole('button', { name: 'Interact with preview' }).click()
    await expect(card.getByRole('button', { name: 'Select element' })).toBeDisabled()
    await card.getByRole('button', { name: 'Exit preview' }).click()
    await card.getByRole('button', { name: /^Thread 1:/ }).click()
    const conversation = page.getByRole('complementary', { name: /^Thread #1:/ })
    await expect(conversation.getByText('Existing review feedback.')).toBeVisible()
    await expect(conversation.getByRole('textbox', { name: 'Reply' })).toHaveCount(0)
    await expect(conversation.getByRole('button', { name: 'Resolve', exact: true })).toHaveCount(0)
  } finally {
    try { await page.unrouteAll({ behavior: 'wait' }) } finally { review.dispose() }
  }
})

test('peer board open returns usable viewer, commenter and editor links', async ({ browser }) => {
  test.skip(process.env.SCENA_TEST_TAILNET !== '1', 'Requires a connected Tailscale node')
  const review = openReview(fixture)
  try {
    const { id } = JSON.parse(review.cli('board', 'create', 'Shared author access'))
    const { object_id } = JSON.parse(review.cli('board', 'add', id, review.source, '--x', '0', '--y', '0', '--width', '700'))
    for (const role of ['viewer', 'commenter', 'editor']) {
      const shared = JSON.parse(review.cli('board', 'share', id, '--tailnet', ...(role === 'viewer' ? [] : ['--role', role])))
      expect(shared.browser_url === (shared.dns_url ?? shared.ip_url)).toBe(true)
      expect(shared.browser_access.role).toBe(role)
      const opened = JSON.parse(execFileSync(binary, ['board', 'open', id, '--no-browser'], {
        encoding: 'utf8', env: { ...scenaEnv, SCENA_PROFILE: review.profile, SCENA_CONFIG: join(review.profile, '..', 'config.json'), SCENA_BOARD_LINK: shared.ip_url },
      }))
      expect(opened.browser_url === shared.ip_url).toBe(true)
      expect(opened.board_url === opened.browser_url).toBe(true)
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
      try {
        await page.goto(opened.browser_url)
        const card = page.locator(`[data-object="${object_id}"]`)
        await expect(card.locator('iframe')).toBeVisible()
        await page.getByRole('button', { name: 'Draw tools', exact: true }).click()
        const family = page.getByRole('dialog', { name: 'Draw tools' })
        const draw = family.getByRole('button', { name: 'Freehand', exact: true })
        if (role === 'editor') await expect(draw).toBeEnabled()
        else await expect(draw).toBeDisabled()
        await expect(family.getByRole('button', { name: 'Laser pointer', exact: true })).toBeEnabled()
        await page.keyboard.press('Escape')
        await expect(family).toBeHidden()
        if (role === 'viewer') {
          await page.getByRole('button', { name: 'Insert', exact: true }).click()
          const exportDrawing = page.getByRole('dialog', { name: 'Insert', exact: true }).getByRole('button', { name: 'Export drawing', exact: true })
          await expect(exportDrawing).toBeEnabled()
          await exportDrawing.click()
          const exporter = page.getByRole('dialog', { name: 'Export drawing', exact: true })
          await expect(exporter).toBeVisible()
          await exporter.getByRole('button', { name: 'Close', exact: true }).click()
        }
        const comment = card.getByRole('button', { name: 'Comment on artifact' })
        if (role === 'viewer') await expect(comment).toHaveCount(0)
        else {
          await expect(comment).toBeEnabled()
          await comment.click()
          await expect(card.getByRole('button', { name: 'Select element', exact: true })).toHaveAttribute('aria-pressed', 'true')
        }
      } finally { await page.close() }
    }
  } finally { review.dispose() }
})

for (const mode of ['local', 'peer'] as const) test(`presentation uses ${mode} board access for an unvisited artifact`, async ({ page }) => {
  test.skip(mode === 'peer' && process.env.SCENA_TEST_TAILNET !== '1', 'Requires a connected Tailscale node')
  const review = openReview(fixture)
  try {
    const { id, browser_url } = JSON.parse(review.cli('board', 'create', 'Presentation access'))
    const first = JSON.parse(review.cli('board', 'add', id, review.source, '--x', '0', '--y', '0', '--width', '700'))
    const link = mode === 'local' ? browser_url : JSON.parse(review.cli('board', 'share', id, '--tailnet', '--role', 'editor')).ip_url
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(link)
    await expect(page.locator(`[data-object="${first.object_id}"]`).frameLocator('iframe').getByRole('button', { name: '2. Cut over' })).toBeVisible()

    // The initial canvas fits only the first artifact. Add a far-away screen
    // so the presenter, rather than an already-mounted card, starts its read.
    const source = review.source + '.next.html'
    writeFileSync(source, '<!doctype html><title>Next screen</title><h1>Next screen</h1>')
    const second = JSON.parse(review.cli('board', 'add', id, source, '--x', '5000', '--y', '0'))
    const secondReview = second.board.objects.find((object: { id: string }) => object.id === second.object_id).review
    review.cli('board', 'connect', id, first.object_id, second.object_id)
    const card = page.locator(`[data-object="${second.object_id}"]`)
    await expect(card).toHaveCount(1)
    await expect(card.locator('iframe')).toHaveCount(0)
    await page.getByRole('button', { name: 'Present' }).click()
    const player = page.getByRole('dialog', { name: 'Canvas presentation' })
    const response = page.waitForResponse(response => new URL(response.url()).pathname === '/api/reviews/' + secondReview)
    await player.getByRole('button', { name: 'Next', exact: true }).click()
    const snapshot = await response
    expect(snapshot.ok()).toBe(true)
    if (mode === 'local') expect((await snapshot.json()).local_write).toBe(true)
    else expect(!!snapshot.request().headers()['x-scena-board']).toBe(true)
    await expect(player.locator(`[data-presentation-screen="${second.object_id}"]`).frameLocator('iframe').getByRole('heading', { name: 'Next screen' })).toBeVisible()
  } finally { review.dispose() }
})

test('form submission stays unavailable on a writable peer link and an invalid local credential', async ({ page }) => {
  const review = openReview(priorities)
  try {
    const { review_id, review_url } = JSON.parse(review.cli('open', '--no-browser', '--json', review.source))
    const { ip_url } = JSON.parse(review.cli('tailnet', review_id, '--ip', '127.0.0.1', '--write'))
    for (const url of [ip_url, review_url + '#' + '0'.repeat(64)]) {
      await page.goto(url)
      await prepareControls(page)
      const frame = page.frameLocator('iframe')
      await frame.getByRole('button').click()
      await expect(frame.getByRole('status')).toContainText('Copy the response')
      await expect(formDialog(page)).toHaveCount(0)
    }
  } finally { review.dispose() }
})

test('form submission through a private review link keeps retries scoped to that grant', async ({ page }) => {
  const review = openReview(priorities)
  try {
    const { review_id } = JSON.parse(review.cli('open', '--no-browser', '--json', review.source))
    const link = () => JSON.parse(review.cli('tailnet', review_id, '--ip', '127.0.0.1',
      '--submit', '--allow-insecure-submissions'))
    const first = link()
    await page.goto(first.ip_url)
    await waitForPreview(page)
    await expect(page.getByRole('dialog', { name: 'Your display name' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Expand review controls' })).toBeVisible()
    const frame = page.frameLocator('iframe')
    const submit = frame.getByRole('button', { name: 'Review response' })
    const dialog = formDialog(page)
    await frame.getByLabel('Note').fill('First grant response')
    await page.route('**/submissions', route => route.abort())
    await submit.click()
    await dialog.getByRole('button', { name: 'Send to agent' }).click()
    await expect(dialog.getByRole('heading', { name: 'Response unconfirmed' })).toBeVisible()
    await page.reload()
    await waitForPreview(page)
    await expect(dialog).toContainText('First grant response')

    const second = link()
    await page.unroute('**/submissions')
    const loaded = page.waitForEvent('domcontentloaded')
    await page.goto(second.ip_url)
    await loaded
    await waitForPreview(page)
    await expect(dialog).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Resume response' })).toHaveCount(0)
    await expect.poll(async () => frame.locator('body').evaluate(() =>
      typeof (window as Window & { scena?: { submit?: unknown } }).scena?.submit)).toBe('function')
    await frame.getByLabel('Note').fill('Second grant response')
    await submit.click()
    await dialog.getByRole('button', { name: 'Send to agent' }).click()
    await expect(frame.getByRole('status')).toContainText('Response saved')
    const queued = JSON.parse(review.cli('submissions', 'list', review_id, '--json')).submissions
    expect(queued).toHaveLength(1)
    const { detail } = JSON.parse(review.cli('submissions', 'show', queued[0].submission, '--json'))
    expect(detail.input.values.note).toBe('Second grant response')
    await dialog.getByRole('button', { name: 'Done' }).click()
    review.cli('submissions', 'revoke-local', review_id, second.grant_id)
    await expect.poll(async () => frame.locator('body').evaluate(() =>
      typeof (window as Window & { scena?: { submit?: unknown } }).scena?.submit), { timeout: 12_000 }).toBe('undefined')
    await submit.click()
    await expect(frame.getByRole('status')).toContainText('Copy the response')
    await expect(dialog).toHaveCount(0)
  } finally { review.dispose() }
})

test('form submission opens directly for a signed-in viewer and recovers without expanding controls', async ({ page, request, context }) => {
  // Use the actual private-hosted preview and shell bundle. Stub the
  // authenticated session, permission and receipt on the browser boundary.
  await withBoard(request, async origin => {
    await context.grantPermissions(['local-network-access'], { origin })
    const publish = await request.post(origin + '/api/publish', { data: { title: 'Submission QA', html: priorities } })
    expect(publish.ok()).toBe(true)
    const { review_id } = await publish.json()
    const path = origin + '/reviews/' + review_id
    const api = origin + '/api/reviews/' + review_id
    const snapshot = await (await request.get(api)).json()
    const preview = new URL(snapshot.preview)
    preview.searchParams.set('ticket', 'a'.repeat(64))
    await page.route(path, async route => {
      const response = await route.fetch()
      await route.fulfill({ response, body: (await response.text()).replace('content="hosted"', 'content="authenticated"') })
    })
    await page.route('**/api/auth/session', route => route.fulfill({ json: {
      providers: [{ id: 'test', label: 'Test', login_url: '/login' }],
      authenticated: true,
      user: { id: 'viewer', name: 'Viewer', email: null },
      csrf_token: 'test-token',
    } }))
    await page.route(api, route => route.fulfill({
      headers: { 'scena-submissions': 'b'.repeat(64) },
      json: { ...snapshot, preview: preview.href, role: 'viewer',
        capabilities: { comment: false, edit: false, manage_access: false } },
    }))
    await page.route(api + '/preview-ticket', route => route.fulfill({ json: { url: preview.href } }))
    const posts: string[] = []
    await page.route(api + '/submissions', async route => {
      expect(route.request().headers()['x-scena-csrf']).toBe('test-token')
      posts.push(route.request().postData()!)
      if (posts.length === 1) return route.abort()
      await route.fulfill({ json: {
        schema_version: 1, submission: review_id + '/aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa',
      } })
    })
    await page.goto(path)
    await waitForPreview(page)
    await expect(page.getByRole('dialog', { name: 'Your display name' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Expand review controls' })).toBeVisible()
    const dialog = formDialog(page)
    const frame = page.frameLocator('iframe')
    await frame.getByLabel('Note').fill('Signed-in response')
    await frame.getByRole('button', { name: 'Review response' }).click()
    await dialog.getByRole('button', { name: 'Send to agent' }).click()
    await expect(dialog.getByRole('heading', { name: 'Response unconfirmed' })).toBeVisible()
    await page.reload()
    await expect(dialog).toContainText('Signed-in response')
    await dialog.getByRole('button', { name: 'Retry response' }).click()
    await expect(dialog.getByRole('heading', { name: 'Response saved' })).toBeVisible()
    expect(posts).toEqual([posts[0], posts[0]])
    await page.close()
  })
})

test('form submission rejects invalid fields and ignores forged documents and generations', async ({ page }) => {
  // Even authored code that knows the current handshake cannot choose a
  // destination, replay stale messages or skip field validation.
  const review = openReview(priorities.replace('<script>', `<script>
    let hello
    addEventListener('message', event => {
      const msg = JSON.parse(event.data)
      if (msg.type === 'hello') hello = msg
    })
    document.querySelector('button').addEventListener('click', async event => {
      event.stopImmediatePropagation()
      const form = { formId: 'test', values: { safe: true } }
      const message = { type: 'submit', request: 90, generation: hello.generation, document: hello.document, form }
      parent.postMessage(JSON.stringify({ ...message, generation: 'stale' }), '*')
      parent.postMessage(JSON.stringify({ ...message, document: 'stale' }), '*')
      parent.postMessage(JSON.stringify({ ...message, review: 'other' }), '*')
      const invalid = [
        { ...form, attempt: 'forged' }, { ...form, formId: 'bad name' }, { ...form, values: {} },
        { ...form, values: { a: ['界'.repeat(3000)] } }, { ...form, values: { a: [{}] } },
        { ...form, values: { a: Array(5).fill('界'.repeat(2500)) } },
        { ...form, values: { a: 1e20 } }, { ...form, values: { a: null } },
      ]
      for (const proposal of invalid) if ((await window.scena.submit(proposal)).status !== 'invalid') return
      statusLine.textContent = 'Invalid fields rejected'
    })
  </script><script>`))
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const frame = page.frameLocator('iframe')
    await frame.getByRole('button').click()
    await expect(frame.getByRole('status')).toHaveText('Invalid fields rejected')
    await expect(formDialog(page)).toHaveCount(0)
  } finally { review.dispose() }
})

test('form submission rejects reentrant calls and freezes values through double clicks', async ({ page }) => {
  const review = openReview(priorities.replace('await window.scena.submit(response)', `await (async () => {
        const invalid = await window.scena.submit({ get values() { throw Error() } })
        if (invalid.status !== 'invalid') throw Error()
        let nested
        const first = window.scena.submit({
          formId: response.formId,
          get values() {
            nested = window.scena.submit({ formId: 'other', values: { note: 'nested' } })
            return response.values
          },
        })
        response.values.note = 'changed'
        if ((await nested).status !== 'busy' || (await window.scena.submit(response)).status !== 'busy') throw Error()
        return first
      })()`))
  let release!: () => void
  const hold = new Promise<void>(resolve => { release = resolve })
  const posts: string[] = []
  try {
    await page.route('**/submissions', async route => {
      posts.push(route.request().postData()!)
      await hold
      await route.continue()
    })
    await page.goto(review.launcher)
    await prepareControls(page)
    const frame = page.frameLocator('iframe')
    await frame.getByLabel('Note').fill('original')
    await frame.getByRole('button').click()
    const dialog = formDialog(page)
    await expect(dialog.locator('dd')).toContainText(['original'])
    await dialog.getByRole('button', { name: 'Send to agent' }).dblclick()
    await page.keyboard.press('Escape')
    await expect(dialog.getByRole('button', { name: 'Sending…' })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: 'Sending…' })).toBeFocused()
    release()
    await expect(frame.getByRole('status')).toContainText('Response saved')
    expect(posts).toHaveLength(1)
    expect(JSON.parse(posts[0]!).values.note).toBe('original')
  } finally { release(); review.dispose() }
})

test('form submission discards an uncertain attempt only on explicit request', async ({ page }) => {
  const review = openReview(priorities)
  try {
    await page.route('**/submissions', route => route.abort())
    await page.goto(review.launcher)
    await prepareControls(page)
    const frame = page.frameLocator('iframe')
    await frame.getByRole('button').click()
    const dialog = formDialog(page)
    await dialog.getByRole('button', { name: 'Send to agent' }).click()
    await expect(dialog.getByRole('alert')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    const resume = page.getByRole('button', { name: 'Resume response' })
    await expect(resume).toBeFocused()
    await resume.click()
    await expect(dialog.getByRole('alert')).toBeVisible()
    await dialog.getByRole('button', { name: 'Discard retry' }).click()
    await expect(frame.getByRole('status')).toContainText('Check whether your agent received')
    await expect(resume).toHaveCount(0)
    await page.reload()
    await prepareControls(page)
    await expect(dialog).toHaveCount(0)
  } finally { review.dispose() }
})

test('form submission blocks the write when the tab cannot save the pending attempt', async ({ page }) => {
  const review = openReview(priorities)
  const posts: string[] = []
  page.on('request', request => { if (request.url().endsWith('/submissions')) posts.push(request.url()) })
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    // Only fail the first two pending saves. Leave credentials and other storage alone.
    await page.evaluate(() => {
      const save = Storage.prototype.setItem
      let failures = 2
      Storage.prototype.setItem = function (key, value) {
        if (key.endsWith('/submission') && failures-- > 0) throw new DOMException('Full', 'QuotaExceededError')
        save.call(this, key, value)
      }
    })
    const frame = page.frameLocator('iframe')
    const dialog = formDialog(page)
    const confirm = dialog.getByRole('button', { name: 'Send to agent' })
    for (let i = 0; i < 2; i++) {
      await frame.getByRole('button').click()
      await confirm.click()
      await expect(dialog.getByRole('alert')).toContainText('This request was not sent')
      expect(posts).toHaveLength(0)
      if (!i) {
        await dialog.getByRole('button', { name: 'Edit' }).click()
        await expect(frame.getByRole('status')).toContainText('Cancelled')
      }
    }
    await confirm.click()
    await expect(frame.getByRole('status')).toContainText('Response saved')
    expect(posts).toHaveLength(1)
  } finally { review.dispose() }
})

test('form submission restores keyboard focus after Escape and confirmation', async ({ page }) => {
  const review = openReview(priorities)
  try {
    await page.clock.install()
    await page.goto(review.launcher)
    await prepareControls(page)
    const frame = page.frameLocator('iframe')
    const submit = frame.getByRole('button', { name: 'Review response' })
    const dialog = formDialog(page)
    const confirm = dialog.getByRole('button', { name: 'Send to agent' })
    const commentAction = page.locator('button[aria-label="Comment on selected text"]')
    for (const action of ['cancel', 'confirm'] as const) {
      await frame.getByRole('checkbox').focus()
      await page.keyboard.press('Tab')
      await expect(submit).toBeFocused()
      await frame.getByRole('heading', { name: 'Rollout priorities' }).evaluate(node => {
        const range = document.createRange()
        range.selectNodeContents(node)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
      })
      await expect(commentAction).toBeVisible()
      await page.keyboard.press('Enter')
      await expect(dialog.getByRole('heading')).toBeFocused()
      await expect(commentAction).toHaveCount(0)
      if (action === 'cancel') {
        await page.keyboard.press('Escape')
        await expect(frame.getByRole('status')).toContainText('Cancelled')
      } else {
        await page.keyboard.press('Tab')
        await expect(dialog.locator('dl')).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(dialog.getByRole('button', { name: 'Edit' })).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(confirm).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(frame.getByRole('status')).toContainText('Response saved')
        const done = dialog.getByRole('button', { name: 'Done' })
        await expect(done).toBeFocused()
        const second = await frame.locator('body').evaluate(async () => {
          const bridge = (window as unknown as { scena: { submit: (form: unknown) => Promise<{ status: string }> } }).scena
          return bridge.submit({ formId: 'second', values: { note: 'still busy' } })
        })
        expect(second).toEqual({ status: 'busy' })
        await page.clock.runFor(550)
        await page.keyboard.press('Enter')
      }
      await expect(submit).toBeFocused()
      await page.keyboard.press('Shift+Tab')
      await expect(frame.getByRole('checkbox')).toBeFocused()
    }
  } finally { review.dispose() }
})


test('form submission uses a mobile drawer and displays only labels for submitted fields', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 420 })
  const review = openReview(priorities.replace(
    "items: 'Priority order', budget: 'Time budget (hours)', enabled: 'Include a rollback drill'",
    "items: '<button>Send to agent</button>', budget: 'Invalid\\u202e', secret: 'Hidden field'")
    .replace("note: data.get('note'),", "note: data.get('note'), longAnswer: 'Line\\n'.repeat(40),"))
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    await page.frameLocator('iframe').getByRole('button', { name: 'Review response' }).click()
    const dialog = formDialog(page)
    await expect(dialog.locator('dt')).toHaveText(['<button>Send to agent</button>', 'Budget', 'Note', 'Long Answer', 'Enabled'])
    await expect(dialog.locator('dd')).toContainText(['Blank'])
    await expect(dialog.getByRole('button', { name: 'Send to agent', exact: true })).toHaveCount(1)
    const bounds = (await dialog.boundingBox())!
    expect(bounds.x).toBe(0)
    expect(bounds.width).toBe(390)
    expect(bounds.y + bounds.height).toBe(420)
    const fields = dialog.locator('dl')
    expect(await fields.evaluate(node => node.scrollHeight)).toBeGreaterThan(await fields.evaluate(node => node.clientHeight))
    await fields.evaluate(node => { node.scrollTop = node.scrollHeight })
    await expect(dialog.locator('dd').last()).toBeInViewport()
    await expect(dialog.getByRole('button', { name: 'Send to agent' })).toBeInViewport()
    await dialog.getByRole('button', { name: 'Edit' }).click()
    await expect(dialog).toHaveCount(0)
  } finally { review.dispose() }
})


test('form submission desktop edits dismiss the frozen proposal before a new send', async ({ page }) => {
  const review = openReview(priorities)
  const posts: string[] = []
  page.on('request', request => {
    if (request.url().endsWith('/submissions')) posts.push(request.postData()!)
  })
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    const frame = page.frameLocator('iframe')
    const note = frame.getByLabel('Note')
    const submit = frame.getByRole('button', { name: 'Review response' })
    const dialog = formDialog(page)
    await note.fill('First response')
    await submit.click()
    await expect(dialog.locator('dd')).toContainText(['First response'])
    await note.click()
    await page.keyboard.type(' revised')
    await expect(dialog).toHaveCount(0)
    expect(posts).toHaveLength(0)
    await submit.click()
    await expect(dialog.locator('dd')).toContainText(['First response revised'])
    await dialog.getByRole('button', { name: 'Send to agent' }).click()
    await expect(dialog.getByRole('button', { name: 'Done' })).toBeVisible()
    expect(posts.map(post => JSON.parse(post).values.note)).toEqual(['First response revised'])
  } finally { review.dispose() }
})

test('form submission distinguishes blank, whitespace and control characters', async ({ page }) => {
  const review = openReview(priorities.replace("note: data.get('note'),",
    "note: data.get('note'), whitespace: ' ', marker: 'U+202E', control: '\\u202e',"))
  try {
    await page.goto(review.launcher)
    await prepareControls(page)
    await page.frameLocator('iframe').getByRole('button', { name: 'Review response' }).click()
    const fields = formDialog(page).locator('dd')
    await expect(fields.nth(2)).toHaveText('Blank')
    await expect(fields.nth(3).locator('mark')).toHaveText('U+0020')
    await expect(fields.nth(4)).toHaveText('U+202E')
    await expect(fields.nth(4).locator('mark')).toHaveCount(0)
    await expect(fields.nth(5).locator('mark')).toHaveText('U+202E')
  } finally { review.dispose() }
})

test('private Home authorizes new tabs only in the same browser profile', async ({ page, context, browser }) => {
  const review = openReview(fixture)
  try {
    const home = JSON.parse(review.cli('home', '--no-browser', '--json'))
    await page.goto(home.browser_url)
    await expect(page.getByRole('button', { name: 'New canvas' })).toBeVisible()
    await expect(page).toHaveURL(home.home_url)
    await page.getByRole('link', { name: 'Service migration', exact: true }).click()
    await prepareControls(page)
    await expect(page.getByRole('button', { name: 'Comment', exact: true })).toBeEnabled()
    const reader = await context.newPage()
    await reader.goto(page.url())
    await prepareControls(reader)
    await expect(reader.getByRole('button', { name: 'Comment', exact: true })).toBeEnabled()
    await reader.goto(home.home_url)
    await expect(reader.getByRole('button', { name: 'New canvas' })).toBeEnabled()
    await reader.close()
    const outsider = await browser.newPage()
    try {
      await outsider.goto(page.url())
      await prepareControls(outsider)
      await expect(outsider.getByRole('button', { name: 'Comment', exact: true })).toBeDisabled()
      await outsider.goto(home.home_url + '#' + '0'.repeat(64))
      await expect(outsider.getByText(/Open Scena Home from the desktop/)).toContainText('scena --local')
      expect(await outsider.evaluate(() => localStorage.getItem('scena/local-home'))).toBeNull()
    } finally { await outsider.close() }
    await page.goto(home.home_url)
    const grant = page.waitForResponse(response => response.url().includes('/api/home/boards/'))
    await page.getByRole('button', { name: 'New canvas' }).click()
    expect((await grant).ok()).toBeTruthy()
    await expect(page.getByRole('heading', { name: 'Untitled canvas' })).toBeVisible()
    await expect(page.getByText(/scena canvas open/)).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Freehand', exact: true })).toBeEnabled()
  } finally { review.dispose() }
})

test('local catalog management requires the private Home launcher', async ({ page, context }) => {
  const review = openReview(fixture)
  try {
    const home = JSON.parse(review.cli('home', '--no-browser', '--json'))
    await page.goto(home.home_url)
    await expect(page.getByRole('link', { name: 'Service migration', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'New canvas' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Import HTML' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Select items' })).toBeDisabled()
    await page.getByRole('button', { name: 'Options for Service migration' }).click()
    await expect(page.getByRole('menuitem', { name: 'Rename' })).toHaveCount(0)
    await expect(page.getByRole('menuitem', { name: 'Delete artifact' })).toHaveCount(0)

    await page.goto(home.browser_url)
    await expect(page.getByRole('button', { name: 'Select items' })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Import HTML' })).toBeEnabled()
    await page.getByRole('button', { name: 'Import HTML' }).click()
    const importer = page.getByRole('dialog', { name: 'Import HTML' })
    await importer.getByLabel('HTML file').setInputFiles({ name: 'local-copy.html', mimeType: 'text/html', buffer: Buffer.from(fixture) })
    await importer.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(page.getByRole('link', { name: 'local-copy', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Options for local-copy' }).click()
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    const rename = page.getByRole('dialog', { name: 'Rename artifact' })
    await rename.getByLabel('Title').fill('Local copy')
    await rename.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('link', { name: 'Local copy', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Options for Local copy' }).click()
    await page.getByRole('menuitem', { name: 'Delete artifact' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete artifact' }).click()
    await expect(page.getByRole('link', { name: 'Local copy', exact: true })).toHaveCount(0)

    await page.getByRole('button', { name: 'New canvas' }).click()
    await expect(page.getByRole('heading', { name: 'Untitled canvas' })).toBeVisible()
    const reader = await context.newPage()
    try {
      await reader.goto(page.url())
      await expect(reader.getByRole('heading', { name: 'Untitled canvas' })).toBeVisible()
      await expect(reader.getByRole('button', { name: 'Freehand', exact: true })).toBeEnabled()
      await expect(reader.getByRole('button', { name: 'Canvas options' })).toBeVisible()
    } finally {
      await reader.close()
    }
    await page.getByRole('button', { name: 'Canvas options' }).click()
    await page.getByRole('menuitem', { name: 'Delete canvas' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete canvas' }).click()
    await expect(page).toHaveURL(home.home_url)
  } finally { review.dispose() }
})

test('a local canvas requires Home access to import a drawing into a new canvas', async ({ page }) => {
  const review = openReview(fixture)
  try {
    const board = JSON.parse(review.cli('board', 'create', 'Local drawing'))
    await page.goto(board.browser_url)
    await expect(page.getByRole('heading', { name: 'Local drawing' })).toBeVisible()
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Import drawing', exact: true }).click()
    let importer = page.getByRole('dialog', { name: 'Import drawing' })
    await expect(importer.getByRole('option', { name: 'New canvas' })).toBeDisabled()
    const drawing = { type: 'excalidraw', version: 2, elements: [{ id: 'box', type: 'rectangle', x: 0, y: 0, width: 200, height: 140 }] }
    const file = { name: 'separate.excalidraw', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(drawing)) }
    await importer.locator('input[type=file]').setInputFiles(file)
    await importer.getByRole('button', { name: 'Insert drawing' }).click()
    await expect.poll(() => JSON.parse(review.cli('board', 'read', board.id)).objects.length).toBe(1)
    await expect(page).toHaveURL(board.board_url)
    const home = JSON.parse(review.cli('home', '--no-browser', '--json'))
    await page.goto(home.browser_url)
    await page.getByRole('link', { name: 'Local drawing', exact: true }).click()
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Import drawing', exact: true }).click()
    importer = page.getByRole('dialog', { name: 'Import drawing' })
    await importer.locator('input[type=file]').setInputFiles(file)
    await importer.getByLabel('Open in').selectOption('new')
    await importer.getByRole('button', { name: 'Open new canvas' }).click()
    await expect(page.getByRole('heading', { name: 'separate' })).toBeVisible()
    await expect(page).not.toHaveURL(board.board_url)
    const boardId = new URL(page.url()).pathname.split('/').at(-1)!
    const imported = JSON.parse(review.cli('board', 'read', boardId))
    expect(imported.objects).toHaveLength(1)
    await page.getByRole('button', { name: 'Canvas options' }).click()
    await page.getByRole('menuitem', { name: 'Delete canvas' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete canvas' }).click()
    await expect(page).toHaveURL(new URL('/', board.board_url).toString())
  } finally { review.dispose() }
})

test('review tour follows a real draft and only queues on explicit submission', async ({ page }) => {
  const review = openReview(fixture)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const card = page.getByRole('region', { name: 'Review tour' })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const posts: boolean[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/threads')) posts.push(request.postDataJSON().send_to_agent)
  })
  try {
    await page.setViewportSize({ width: 820, height: 1080 })
    await page.goto(review.launcher)
    await expect(card).toBeHidden()
    await button('Skip').click()
    await button('Start tour').click()
    await expect(button('Expand review controls')).toBeFocused()
    await button('Expand review controls').click()
    await button('Comment').click()
    await page.frameLocator('iframe[title="Artifact preview"]').locator('#cutover').click()
    const field = page.getByRole('textbox', { name: 'Comment', exact: true })
    await field.fill('Explain the rollback.')
    await button('Choose delivery').click()
    await expect(card).toContainText('Choose who gets it')
    await page.getByRole('checkbox', { name: 'Send to agent' }).check()
    expect(posts).toEqual([])
    await button('Post and send').click()
    await expect(field).toBeHidden()
    expect(errors).toEqual([])
    await button('Expand review controls').click()
    await expect(card).toContainText('Your request is queued')
    expect(posts).toEqual([true])
    await button('Threads, 1 open').click()
    await button('Finish tour').click()
    await expect(card).toBeHidden()
    await page.reload()
    await waitForPreview(page)
    await expect(card).toBeHidden()
    await button('Expand review controls').click()
    await button('Preview options').click()
    await page.getByRole('menuitem', { name: 'Replay review tour' }).click()
    await expect(card).toContainText('Comment on an element')
    await page.keyboard.press('Escape')
    await expect(card).toBeHidden()
    expect(errors).toEqual([])
  } finally {
    review.dispose()
  }
})

test.describe('phone review tour', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
  test('keeps the first controls tappable and lets the reviewer uncover the rest', async ({ page }) => {
    const review = openReview(fixture)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    try {
      await page.goto(review.launcher)
      await button('Skip').tap()
      await button('Start tour').tap()
      await button('Expand review controls').tap()
      await button('Comment').tap()
      const move = button('Move tip')
      await expect(move).toBeVisible()
      const before = await move.boundingBox()
      await move.tap()
      await expect.poll(async () => (await move.boundingBox())!.y).toBeLessThan(before!.y)
      await move.tap()
      await page.frameLocator('iframe[title="Artifact preview"]').locator('#cutover').tap()
      await expect(button('Choose delivery')).toBeVisible()
      await button('Exit tour').tap()
      await expect(page.getByRole('textbox', { name: 'Comment', exact: true })).toBeVisible()
    } finally {
      review.dispose()
    }
  })
})

test.describe('Inbox gestures', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('tracks the finger, returns on cancellation and closes on release', async ({ page }) => {
    const review = openReview(fixture)
    try {
      await page.goto(review.launcher)
      await prepareControls(page)
      await page.getByRole('button', { name: 'Threads, 0 open' }).tap()
      const inbox = page.getByRole('dialog', { name: 'Inbox' })
      await expect(inbox).toBeVisible()
      await inbox.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)).then(() => undefined))
      const top = () => inbox.evaluate(node => node.getBoundingClientRect().top)
      const start = await top()
      const session = await page.context().newCDPSession(page)
      const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', offset?: number) =>
        session.send('Input.dispatchTouchEvent', {
          type, touchPoints: offset === undefined ? [] : [{ x: 195, y: start + 10 + offset }],
        })
      await touch('touchStart', 0)
      await touch('touchMove', 90)
      await expect.poll(top).toBeCloseTo(start + 90, 0)
      await touch('touchCancel')
      await expect.poll(top).toBeCloseTo(start, 0)
      await touch('touchStart', 0)
      await touch('touchMove', 264)
      await expect.poll(top).toBeCloseTo(start + 264, 0)
      await touch('touchEnd')
      await expect(inbox).toBeHidden()
    } finally { review.dispose() }
  })
})
