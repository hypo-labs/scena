import { expect, test } from '@playwright/test'
import { openApp, toolCalls } from './mcp-host'

const review = {
  review_id: 'd86c9238-aac8-4a0d-a218-07d2fbd87200',
  review_url: 'https://reviews.test/reviews/d86c9238-aac8-4a0d-a218-07d2fbd87200',
  title: 'Launch plan', revision: 'a'.repeat(64), can_write: true, version: 4,
  messages: [], next_offset: null,
}

const scene = `<!doctype html><style>body{padding:8px}h2{margin:0}</style>
  <h2 data-scena-anchor id="start">Overview</h2>
  <p data-scena-anchor="duplicate">Details</p><p data-scena-anchor="duplicate">More</p>
  <div style="height:800px"></div>
  <h2 data-scena-anchor=" cost ">Pricing</h2>
  <div style="height:800px"></div>`

test('steps through unique targets on mobile and posts the highlighted anchor with its original whitespace', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 600 })
  const { app, blockedRequests } = await openApp(page, 'read_feedback', review, [
    { name: 'comment', arguments: { anchor: ' cost ', revision: review.revision, body: 'Currency?' },
      structuredContent: { review_id: review.review_id, thread_id: 'thread-1' } },
    { name: 'read_feedback', structuredContent: review },
  ], { scenaPreview: scene })
  const picker = app.getByRole('combobox', { name: 'Anchor' })
  await expect(picker.locator('option')).toHaveCount(2)
  await expect(picker).toHaveValue('start')
  const frame = app.locator('iframe[title="Comment target preview"]')
  await expect(frame).toHaveAttribute('sandbox', '')
  const target = frame.contentFrame()
  await expect(target.getByText('Overview')).toHaveCSS('outline-style', 'solid')
  const comment = app.getByLabel('Comment', { exact: true })
  await comment.fill('Currency?')
  await app.getByRole('button', { name: 'Next anchor' }).click()
  await expect(picker).toHaveValue(' cost ')
  const heading = target.getByText('Pricing')
  await expect(heading).toHaveCSS('outline-style', 'solid')
  await expect(heading).toBeInViewport()
  await expect(comment).toHaveValue('Currency?')
  await expect(app.getByRole('button', { name: 'Next anchor' })).toBeDisabled()
  expect(await app.locator('.discussion').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await comment.press('Control+Enter')
  await expect(app.getByText('Message sent.')).toBeVisible()
  expect((await toolCalls(page)).map(call => call.name)).toEqual(['comment', 'read_feedback'])
  expect(blockedRequests).toEqual([])
})

test('keeps artifact links, forged markers, and untrusted anchor strings inert in feedback', async ({ page }) => {
  const anchor = 'x"]{}body{color:red}/*'
  const { app, blockedRequests } = await openApp(page, 'read_feedback', review, [], {
    scenaPreview: `<html title="<style>"><body><div data-feedback-index="0">Spoof</div>
      <a href="https://external.test/" data-scena-anchor='${anchor}'>Prices</a>
      <script>parent.postMessage('forged', '*')</script>
      <img src="https://external.test/logo.png" onerror="alert(1)">`,
  })
  const frame = app.frameLocator('iframe[title="Comment target preview"]')
  await expect(frame.getByText('Prices')).toHaveCSS('outline-style', 'solid')
  await expect(frame.locator('[data-feedback-index]')).toHaveCount(1)
  await expect(frame.locator('script, [href], [src], [onerror]')).toHaveCount(0)
  await expect(app.getByRole('combobox', { name: 'Anchor', exact: true })).toHaveValue(anchor)
  await frame.getByText('Prices').click()
  expect(await toolCalls(page)).toHaveLength(0)
  expect(blockedRequests).toEqual([])
})
