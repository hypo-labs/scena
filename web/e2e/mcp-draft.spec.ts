import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { hostMessages, openApp, toolCalls } from './mcp-host'

const draft = { draft: true, revision: 'd'.repeat(64), bytes: 301200, taste: 'paper', connect_requested: [] }

test('draft preview supports native choices without credentials, script, submission or publication', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 520 })
  const scenaPreview = `<!doctype html><style>#more:not(:checked)~p {display:none}</style>
    <h1>Cost comparison</h1>
    <input id="more" type="checkbox" onchange="top.postMessage('draft-change','*')"><label for="more">Breakdown</label>
    <p>Compute and storage</p>
    <details><summary>Rates</summary>Includes tax</details>
    <form action="https://invalid.test/"><input type="password"><input type="file"><button>Save</button></form>
    <script>top.postMessage('draft-script','*')</script>`
  const { app, blockedRequests } = await openApp(page, 'inspect_html', draft, [], { scenaPreview })
  await expect(app.getByText('Unpublished')).toBeVisible()
  const preview = app.frameLocator('iframe')
  await expect(preview.getByText('Compute and storage')).toBeHidden()
  await preview.getByText('Breakdown').click()
  await expect(preview.getByText('Compute and storage')).toBeVisible()
  await preview.getByText('Rates').click()
  await expect(preview.getByText('Includes tax')).toBeVisible()
  await expect(preview.locator('script, form, input:enabled:not([type=checkbox]), button:enabled')).toHaveCount(0)
  await expect(app.getByRole('button', { name: 'Open in Scena' })).toHaveCount(0)
  expect(blockedRequests).toEqual([])
  expect(await toolCalls(page)).toEqual([])
  expect(await hostMessages(page)).not.toContain('draft-script')
  expect(await hostMessages(page)).not.toContain('draft-change')
})

test('draft without metadata never falls through to a review read', async ({ page }) => {
  const { app } = await openApp(page, 'inspect_html', draft)
  await expect(app.getByText(/No inline preview/)).toBeVisible()
  await expect(app.locator('iframe')).toHaveCount(0)
  expect(await toolCalls(page)).toEqual([])
})

test('the shipped inline starter switches fares in the sandbox', async ({ page }) => {
  const url = new URL('../../.agents/skills/scena/assets/inline/index.html', import.meta.url)
  const { app, blockedRequests } = await openApp(page, 'inspect_html', draft, [], { scenaPreview: await readFile(url, 'utf8') })
  const preview = app.frameLocator('iframe')
  await expect(preview.getByText('€74')).toBeVisible()
  await preview.getByText('Private cabin').click()
  await expect(preview.getByText('€210')).toBeVisible()
  await expect(preview.getByText('€74')).toBeHidden()
  expect(blockedRequests).toEqual([])
})
