import { expect, test } from '@playwright/test'
import { openApp, toolCalls } from './mcp-host'

const create = { start: 'create', can_create_canvas: true }
const member = { id: 'a', name: 'Studio', role: 'member' }

test('creates only on confirmation in a selected membership, opens the canvas and returns to Create', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const receipt = { canvas_id: 'board', title: 'Plan', version: 1 }
  const { app } = await openApp(page, 'open_scena', create, [
    { name: 'list_organizations', arguments: { offset: 0 }, structuredContent: {
      organizations: [member, { id: 'b', name: 'Other', role: null }], next_offset: 2,
    } },
    { name: 'list_organizations', arguments: { offset: 2 }, structuredContent: {
      organizations: [{ id: 'c', name: 'Studio', role: 'owner' }],
    } },
    { name: 'create_canvas', structuredContent: receipt },
    { name: 'read_canvas', structuredContent: { ...receipt, objects: [] } },
  ])
  await app.getByRole('button', { name: 'Canvas', exact: true }).click()
  expect(await toolCalls(page)).toEqual([])
  await app.getByRole('button', { name: 'Blank canvas' }).click()
  const confirm = app.getByRole('button', { name: 'Create private canvas' })
  await app.getByLabel('Title').fill(' Plan ')
  await app.getByRole('button', { name: 'Load more organizations' }).click()
  await expect(app.locator('option')).toHaveText(['Choose an organization', 'Studio · a', 'Studio · c'])
  await expect(confirm).toBeDisabled()
  await app.getByLabel('Organization').selectOption('c')
  expect((await toolCalls(page)).map(call => call.name)).toEqual(['list_organizations', 'list_organizations'])
  await expect(confirm).toBeInViewport({ ratio: 1 })
  await confirm.click()
  await expect(app.getByRole('heading', { name: 'Plan' })).toBeVisible()
  await expect.poll(async () => (await toolCalls(page)).slice(2)).toEqual([
    { name: 'create_canvas', arguments: { title: 'Plan', organization_id: 'c' } },
    { name: 'read_canvas', arguments: { canvas_id: 'board', version: 1, offset: 0, limit: 50 } },
  ])
  await app.getByRole('button', { name: 'Back to create' }).click()
  await expect(app.getByLabel('Brief')).toBeVisible()
})

test('blocks a duplicate write after an uncertain response, even across mode changes', async ({ page }) => {
  const { app } = await openApp(page, 'open_scena', create, [
    { name: 'list_organizations', structuredContent: { organizations: [member] } },
    { name: 'create_canvas', structuredContent: {} },
  ])
  await app.getByRole('button', { name: 'Canvas', exact: true }).click()
  await app.getByRole('button', { name: 'Blank canvas' }).click()
  const confirm = app.getByRole('button', { name: 'Create private canvas' })
  await expect(confirm).toBeDisabled()
  await app.getByLabel('Title').fill('é'.repeat(101))
  await expect(confirm).toBeDisabled()
  await app.getByLabel('Title').fill('Plan')
  await confirm.click()
  await expect(app.getByRole('alert')).toContainText('Check Canvases')
  await app.getByRole('button', { name: 'Plan in chat' }).click()
  await app.getByRole('button', { name: 'Blank canvas' }).click()
  await expect(confirm).toHaveCount(0)
  expect((await toolCalls(page)).map(call => call.name)).toEqual(['list_organizations', 'create_canvas'])
})

for (const confirmed of [true, false]) {
  test(`refreshes the original canvas catalog after ${confirmed ? 'confirmed' : 'uncertain'} creation`, async ({ page }) => {
    const created = { canvas_id: 'new', title: 'Fresh board', version: 1, objects: [] }
    const { app } = await openApp(page, 'list_canvases', { canvases: [], can_write: true }, [
      { name: 'list_organizations', structuredContent: { organizations: [member] } },
      { name: 'create_canvas', structuredContent: confirmed ? created : {} },
      { name: 'list_canvases', structuredContent: { canvases: [created], can_write: true } },
    ])
    const click = (name: string) => app.getByRole('button', { name, exact: true }).click()
    await click('Create')
    await click('Canvas')
    await click('Blank canvas')
    await app.getByLabel('Title').fill(created.title)
    await click('Create private canvas')
    if (!confirmed) await expect(app.getByRole('alert')).toContainText('Check Canvases')
    await click(confirmed ? 'Back to canvases' : 'Canvases')
    await expect(app.getByRole('button', { name: created.title })).toBeVisible()
    expect((await toolCalls(page)).map(call => call.name)).toEqual(['list_organizations', 'create_canvas', 'list_canvases'])
  })
}
