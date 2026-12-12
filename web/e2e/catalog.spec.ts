import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'

const binary = fileURLToPath(new URL('../../target/debug/scena', import.meta.url))
const html = readFileSync(new URL('../../tests/fixtures/proposal.html', import.meta.url), 'utf8')

async function availablePort() {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const address = socket.address()
  socket.close()
  await once(socket, 'close')
  if (!address || typeof address === 'string') throw Error('Missing test port')
  return address.port
}

test('opens the HTML gallery and returns to the conversation from Reviews', async ({ page, request }) => {
  const port = await availablePort()
  const origin = 'http://127.0.0.1:' + port
  const preview = 'http://localhost:' + port
  const data = mkdtempSync(join(tmpdir(), 'scena-catalog-'))
  const server = spawn(binary, ['serve', '--listen', '127.0.0.1:' + port, '--data-dir', data,
    '--public-url', origin, '--preview-origin', preview])
  const exited = once(server, 'exit')
  try {
    await expect.poll(async () => request.get(origin + '/healthz').then(r => r.ok(), () => false)).toBe(true)
    for (const title of ['Cutover plan', 'Service migration']) {
      const result = await request.post(origin + '/api/publish', { data: { title, html } })
      expect(result.ok()).toBe(true)
    }
    await page.setViewportSize({ width: 1280, height: 820 })
    await page.goto(origin)
    await expect(page.locator('.brand-bar')).toHaveCSS('height', '44px')
    const search = page.getByRole('searchbox', { name: 'Search by title' })
    await expect(search).toBeVisible()
    const centers = await page.locator('header h1, .catalog-search, .catalog-search svg, .catalog-search input')
      .evaluateAll(nodes => nodes.map(node => {
        const box = node.getBoundingClientRect()
        return box.top + box.height / 2
      }))
    expect(centers).toHaveLength(4)
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1)
    await search.fill('migration')
    const frame = page.locator('iframe')
    await expect(frame).toHaveCount(1)
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
    await expect(frame).toHaveAttribute('src', new RegExp('^' + preview + '/preview/'))
    await expect(frame.contentFrame().getByText('2. Cut over')).toBeVisible()
    await page.getByRole('button', { name: 'Compact list' }).click()
    await expect(frame).toHaveCount(0)
    await page.getByRole('button', { name: 'Show gallery' }).click()
    await search.fill('missing')
    await expect(page.getByText('No matching artifacts.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filters' }).click()
    await page.getByLabel('Sort by').selectOption('Title')
    await expect(page.locator('.catalog-title').first()).toHaveText('Cutover plan')
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.locator('iframe')).toHaveCount(2)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    await page.getByRole('link', { name: 'Service migration', exact: true }).click()
    await page.getByRole('button', { name: 'Skip' }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Ready$/ })).toBeAttached()
    await page.getByRole('button', { name: 'Expand review controls' }).click()
    await expect(page.getByRole('banner')).toHaveCount(0)
    expect(await page.locator('iframe').boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 })
    const home = page.getByRole('link', { name: 'All artifacts' })
    await expect(home).toHaveAttribute('href', '/')
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.frameLocator('iframe').getByText('2. Cut over').click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Can we roll back?')
    await page.getByRole('button', { name: 'Post comment' }).click()
    await expect(page.getByRole('button', { name: 'Expand review controls' })).toBeVisible()
    await expect(home).toBeHidden()
    await page.getByRole('button', { name: 'Expand review controls' }).click()
    await home.click()
    await page.getByRole('button', { name: /^Reviews/ }).click()
    await expect(page.getByText('Can we roll back?')).toBeVisible()
    await page.getByRole('button', { name: 'Open only' }).click()
    await page.getByRole('link', { name: 'Service migration', exact: true }).click()
    await expect(page.locator('[data-thread-row]')).toContainText('Can we roll back?')
  } finally {
    server.kill()
    await exited
    rmSync(data, { recursive: true, force: true })
  }
})
