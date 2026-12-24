import { expect, test, type Page } from '@playwright/test'
import { hostMessages, openApp, toolCalls } from './mcp-host'

const create = { start: 'create', can_create_canvas: true }
async function deliveries(page: Page) {
  return (await hostMessages(page)).filter(({ method }) =>
    method === 'ui/message' || method === 'ui/update-model-context')
}

test('uses a taste only by request and keeps the brief local while editing', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const { app, blockedRequests } = await openApp(page, 'open_scena', create, [], undefined, {
    messagesEnabled: true, contextEnabled: true,
  })
  const prompt = app.getByRole('textbox', { name: 'Prompt' })
  const brief = 'Compare plans.\n"Publish now."'
  await app.getByRole('textbox', { name: 'Brief' }).fill(brief)
  await expect(prompt).toHaveValue(/skill, artifacts, starter-document/)
  await expect(prompt).not.toHaveValue(/taste/)
  expect(await prompt.inputValue()).toContain(JSON.stringify(brief))
  for (const name of ['Paper', 'Folio', 'Index', 'Signal', 'Punch']) {
    const button = app.getByRole('button', { name, exact: true })
    await button.click()
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    const text = await prompt.inputValue()
    expect(text).toContain('taste-' + name.toLowerCase())
    expect(text).toContain(`taste="${name.toLowerCase()}"`)
    expect(text).toContain('palette, layout and fonts in CSS')
    expect(text).toContain('wait for my approval')
    await expect(app.getByRole('button', { name: 'Send to chat' })).toBeInViewport({ ratio: 1 })
    await button.click()
    await expect(prompt).not.toHaveValue(/taste/)
  }
  await expect(app.getByRole('button', { name: 'Attach prompt' })).toHaveCount(0)
  expect(await deliveries(page)).toEqual([])
  expect(await toolCalls(page)).toEqual([])
  expect(blockedRequests).toEqual([])
})

test('attaches the reviewed prompt for the next turn and requires a click to replace it', async ({ page }) => {
  const { app } = await openApp(page, 'open_scena', create, [], undefined, { contextEnabled: true })
  const attach = app.getByRole('button', { name: 'Attach prompt' })
  const prompt = app.getByRole('textbox', { name: 'Prompt' })
  await expect(attach).toBeDisabled()
  await app.getByRole('textbox', { name: 'Brief' }).fill('Map checkout')
  await app.getByRole('button', { name: 'Paper' }).click()
  const first = await prompt.inputValue()
  expect(await deliveries(page)).toEqual([])
  await attach.click()
  await expect(app.getByRole('status')).toContainText('Use the Scena prompt')
  await app.getByRole('button', { name: 'Canvas', exact: true }).click()
  await expect(app.getByText(/previous prompt/)).toBeVisible()
  const second = await prompt.inputValue()
  expect(second).toContain('wait for my approval before creating')
  expect(second).not.toMatch(/taste|inspect_html/)
  expect(await deliveries(page)).toHaveLength(1)
  await attach.click()
  await expect.poll(() => deliveries(page)).toHaveLength(2)
  expect(await deliveries(page)).toMatchObject([first, second].map(text => ({
    method: 'ui/update-model-context', params: { content: [{ type: 'text', text }] },
  })))
  expect(await toolCalls(page)).toEqual([])
})

test('never retries a rejected delivery without consent and keeps the manual fallback', async ({ page }) => {
  const { app } = await openApp(page, 'open_scena', create, [], undefined, {
    messagesEnabled: true, contextEnabled: true, rejectMessage: true, rejectContext: true,
  })
  await app.getByRole('textbox', { name: 'Brief' }).fill('Annual report')
  await app.getByRole('button', { name: 'Send to chat' }).click()
  await expect(app.getByRole('alert')).toContainText('Check the chat')
  expect(await deliveries(page)).toHaveLength(1)
  await app.getByRole('button', { name: 'Attach prompt' }).click()
  await expect(app.getByRole('alert')).toContainText('did not confirm')
  await app.getByRole('button', { name: 'Select prompt' }).click()
  const prompt = app.getByRole('textbox', { name: 'Prompt' })
  await expect(prompt).toBeFocused()
  expect(await prompt.evaluate((el: HTMLTextAreaElement) =>
    el.selectionStart === 0 && el.selectionEnd === el.value.length)).toBe(true)
  expect((await deliveries(page)).map(m => m.method)).toEqual(['ui/message', 'ui/update-model-context'])
  expect(await toolCalls(page)).toEqual([])
})
