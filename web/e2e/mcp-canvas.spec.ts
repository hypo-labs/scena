import { expect, test, type Locator, type Page } from '@playwright/test'
import { openApp, toolCalls } from './mcp-host'

const note = { id: 'plan', kind: 'note', text: 'Launch plan', x: 10, y: 20, w: 140, h: 100, style: { font: 'serif' } }
const canvas = {
  canvas_id: '84d8193a-503c-4507-aaa2-89bd237a6210',
  title: 'Team roadmap', version: 3, role: 'editor', can_write: true, can_comment: true,
  objects: [note], next_offset: null,
}

async function drag(page: Page, item: Locator, dx: number, dy: number) {
  await item.hover()
  const box = (await item.boundingBox())!
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 6 })
  await page.mouse.up()
}

test('moves and resizes in canvas coordinates, retains the viewport and uses the new version', async ({ page }) => {
  const moved = { ...note, x: 50, y: 44 }
  const resized = { ...moved, w: 156, h: 108 }
  const { app } = await openApp(page, 'read_canvas', canvas, [
    { name: 'edit_canvas', arguments: { version: 3 }, structuredContent: { canvas_id: canvas.canvas_id, version: 4 } },
    { name: 'read_canvas', arguments: { version: 4 }, structuredContent: { ...canvas, version: 4, objects: [moved] } },
    { name: 'edit_canvas', arguments: { version: 4 }, structuredContent: { ...canvas, version: 5, objects: [resized] } },
    { name: 'edit_canvas', arguments: { version: 5 }, structuredContent: { ...canvas, version: 6, objects: [{ ...resized, text: 'Revised' }] } },
  ])
  const button = (name: string) => app.getByRole('button', { name, exact: true })
  await button('Zoom in').click()
  await drag(page, button(note.text), 50, 30)
  await expect(button('Resize object')).toBeVisible()
  await expect(button('Actual size')).toHaveText('125%')
  await drag(page, button('Resize object'), 20, 10)
  await expect(app.getByText(/156 × 108/)).toBeVisible()
  await button(note.text).dblclick()
  await app.getByRole('textbox', { name: 'Edit note' }).fill('Revised')
  await button('Save').click()
  await expect(button('Revised')).toBeVisible()
  await expect(app.getByRole('region', { name: 'Canvas' })).toHaveAttribute('aria-busy', 'false')
  const edits = (await toolCalls(page)).filter(call => call.name === 'edit_canvas')
  expect(edits.map(edit => edit.arguments)).toEqual([moved, resized, { ...resized, text: 'Revised' }]
    .map((object, i) => ({ canvas_id: canvas.canvas_id, version: 3 + i, put: [object] })))
})

test('rolls back a failed drag, reloads current permissions and blocks writes on locked items', async ({ page }) => {
  const { app } = await openApp(page, 'read_canvas', canvas, [
    { name: 'read_canvas', structuredContent: { ...canvas, version: 5, objects: [{ ...note, locked: true }] } },
    { name: 'read_canvas', structuredContent: { ...canvas, version: 6, role: 'commenter', can_write: false } },
  ])
  const card = app.getByRole('button', { name: note.text })
  await drag(page, card, 50, 30)
  await expect(app.getByRole('alert')).toBeVisible()
  await expect(card).toHaveCSS('left', '10px')
  await app.getByRole('button', { name: 'Reload canvas' }).click()
  await card.click()
  await expect(app.getByText(/Locked/)).toBeVisible()
  await drag(page, card, 20, 30)
  await expect(app.getByRole('button', { name: 'Edit note' })).toHaveCount(0)
  await app.getByRole('button', { name: 'Reload canvas' }).click()
  await expect(app.getByRole('button', { name: 'Add note' })).toHaveCount(0)
  await drag(page, card, 40, 10)
  await expect(app.getByRole('button', { name: 'Comment' })).toBeVisible()
  expect((await toolCalls(page)).map(call => call.name)).toEqual(['edit_canvas', 'read_canvas', 'read_canvas'])
})

test.describe('touch canvas', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 680 } })

  test('places text by touch and retains the draft on a failed save', async ({ page }) => {
    const { app } = await openApp(page, 'read_canvas', { ...canvas, objects: [] })
    await app.getByRole('button', { name: 'Add text' }).tap()
    const text = app.getByRole('textbox', { name: 'Add text' })
    await text.fill('Team milestones')
    await app.locator('.mc-stage').tap({ position: { x: 170, y: 175 } })
    await app.getByRole('button', { name: 'Save' }).tap()
    await expect(app.getByRole('alert')).toBeVisible()
    await expect(text).toHaveValue('Team milestones')
    expect((await toolCalls(page))[0]?.arguments).toMatchObject({ version: 3, put: [
      { text: 'Team milestones', kind: 'text', x: 70, y: 135 },
    ] })
    await app.getByRole('button', { name: 'Cancel' }).tap()
    await app.getByRole('button', { name: 'Rectangle' }).tap()
    await app.locator('.mc-stage').tap({ position: { x: 180, y: 200 } })
    await expect(app.getByRole('alert')).toBeVisible()
    expect((await toolCalls(page))[1]?.arguments).toMatchObject({ put: [{ kind: 'rect', x: 100, y: 152 }] })
    expect(await app.locator('html').evaluate(html => html.scrollWidth <= html.clientWidth)).toBe(true)
  })

  test('a second finger cancels a drag and zooms without saving', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Multi-touch injection requires a Chromium DevTools session.')
    const { app } = await openApp(page, 'read_canvas', canvas)
    const card = app.getByRole('button', { name: note.text })
    await expect(card).toBeVisible()
    const rect = (await card.boundingBox())!
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
    const session = await page.context().newCDPSession(page)
    const touch = (id: number, dx: number) => ({ id, x: x + dx, y })
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch(1, 0)] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [touch(1, 20)] })
    await expect(card).toHaveCSS('left', '30px')
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touch(1, 20), touch(2, 70)] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [touch(1, 20), touch(2, 120)] })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect(app.getByRole('button', { name: 'Actual size' })).toHaveText('200%')
    await expect(card).toHaveCSS('left', '10px')
    expect(await toolCalls(page)).toEqual([])
  })
})

test('requires the same permission snapshot on every page before enabling editing', async ({ page }) => {
  const { app } = await openApp(page, 'read_canvas', { ...canvas, next_offset: 1, snapshot: 'old' }, [
    { name: 'read_canvas', arguments: { offset: 1, snapshot: 'old', version: canvas.version },
      structuredContent: { ...canvas, objects: [], offset: 1, snapshot: 'new' } },
  ])
  await expect(app.getByRole('alert')).toContainText('changed while loading')
  await expect(app.getByRole('button', { name: 'Add note' })).toHaveCount(0)
})

test('draws a bounded freehand stroke and cancels a second gesture', async ({ page }) => {
  const { app } = await openApp(page, 'read_canvas', { ...canvas, objects: [] })
  const pen = app.getByRole('button', { name: 'Freehand' })
  await pen.click()
  const stage = app.locator('.mc-stage')
  const rect = (await stage.boundingBox())!
  await page.mouse.move(rect.x + 60, rect.y + 90)
  await page.mouse.down()
  await page.mouse.move(rect.x + 160, rect.y + 190, { steps: 10 })
  await page.mouse.up()
  await expect(app.getByRole('alert')).toBeVisible()
  expect((await toolCalls(page))[0]?.arguments).toMatchObject({ put: [
    { kind: 'draw', x: 60, y: 90, w: 100, h: 100, points: expect.arrayContaining([[0, 0], [100, 100]]) },
  ] })
  await pen.click()
  await page.mouse.move(rect.x + 90, rect.y + 100)
  await page.mouse.down()
  await page.mouse.move(rect.x + 220, rect.y + 240, { steps: 8 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect(pen).toHaveAttribute('aria-pressed', 'false')
  expect(await toolCalls(page)).toHaveLength(1)
})

test('preserves style fields and requires confirmation before removing an unreferenced note', async ({ page }) => {
  const colored = { ...note, style: { ...note.style, background: '#beebd3' } }
  const { app } = await openApp(page, 'read_canvas', canvas, [
    { name: 'edit_canvas', structuredContent: { ...canvas, version: 4, objects: [colored] } },
    { name: 'edit_canvas', structuredContent: { ...canvas, version: 5, objects: [] } },
  ])
  const button = (name: string) => app.getByRole('button', { name, exact: true })
  await button(note.text).click()
  await button('Mint').click()
  await expect(button(note.text)).toHaveCSS('background-color', 'rgb(190, 235, 211)')
  await button('Delete object').click()
  await button('Cancel').click()
  expect(await toolCalls(page)).toHaveLength(1)
  await button('Delete object').click()
  await button('Delete').click()
  await expect(app.getByText('This canvas is empty.')).toBeVisible()
  expect((await toolCalls(page)).map(call => call.arguments)).toEqual([
    { canvas_id: canvas.canvas_id, version: 3, put: [colored] },
    { canvas_id: canvas.canvas_id, version: 4, remove: [note.id] },
  ])
})

test('protects notes with dependent threads and addresses replies to the original thread', async ({ page }) => {
  const thread = { id: 'comments', kind: 'thread', anchor: note.id, messages: [{ name: 'Jamie', text: 'When?' }],
    x: 20, y: 20, w: 0, h: 0 }
  const { app } = await openApp(page, 'read_canvas', { ...canvas, objects: [note, thread] })
  const button = (name: string) => app.getByRole('button', { name, exact: true })
  await button(note.text).click()
  await expect(button('Edit note')).toBeVisible()
  await expect(button('Delete object')).toHaveCount(0)
  await button('Thread · When?').click()
  await button('Reply').click()
  await app.getByRole('textbox', { name: 'Reply as agent' }).fill('Tomorrow')
  await button('Post as agent').click()
  await expect(app.getByRole('alert')).toBeVisible()
  await button('Post as agent').click()
  await expect.poll(async () => (await toolCalls(page)).length).toBe(2)
  const [first, second] = await toolCalls(page)
  expect(first).toEqual({ name: 'comment_canvas', arguments: {
    canvas_id: canvas.canvas_id, version: 3, body: 'Tomorrow', thread_id: thread.id, attempt: expect.any(String),
  } })
  expect(first).toEqual(second)
})

test('rejects a role downgrade even when the object snapshot stays the same', async ({ page }) => {
  const { app } = await openApp(page, 'read_canvas', { ...canvas, next_offset: 1, snapshot: 'same' }, [
    { name: 'read_canvas', structuredContent: {
      ...canvas, role: 'viewer', can_comment: false, can_write: false, objects: [], offset: 1, snapshot: 'same',
    } },
  ])
  await expect(app.getByRole('alert')).toContainText('changed while loading')
  await expect(app.getByRole('button', { name: 'Add note' })).toHaveCount(0)
})

test('detaches notes at world coordinates after a drag or keyboard move outside a frame', async ({ page }) => {
  const frame = { id: 'frame', kind: 'frame', x: 100, y: 80, w: 200, h: 160 }
  const inside = { ...note, frame: frame.id }
  const edge = { ...inside, x: 195 }
  const { app } = await openApp(page, 'read_canvas', { ...canvas, objects: [frame, inside] }, [
    { name: 'edit_canvas', structuredContent: { ...canvas, version: 4, objects: [frame, edge] } },
  ])
  const card = app.getByRole('button', { name: note.text })
  await drag(page, card, 220, 0)
  await expect(card).toHaveCSS('left', '295px')
  await app.locator('.mc-stage').press('Shift+ArrowRight')
  await expect(app.getByRole('alert')).toBeVisible()
  expect((await toolCalls(page)).map(call => call.arguments?.put)).toEqual([
    [{ ...note, x: 330, y: 100 }], [{ ...note, x: 305, y: 100 }],
  ])
})

test('horizontal resizing preserves thin shapes with pointer and keyboard', async ({ page }) => {
  const rect = { id: 'bar', kind: 'rect', x: 40, y: 50, w: 100, h: 14 }
  const { app } = await openApp(page, 'read_canvas', { ...canvas, objects: [rect] }, [
    { name: 'edit_canvas', structuredContent: { ...canvas, version: 4, objects: [{ ...rect, w: 120 }] } },
  ])
  await app.getByRole('button', { name: 'Rect', exact: true }).click()
  const handle = app.getByRole('button', { name: 'Resize object' })
  await drag(page, handle, 20, 0)
  await expect(app.getByText(/120 × 14/)).toBeVisible()
  await handle.press('ArrowRight')
  await expect(app.getByRole('alert')).toBeVisible()
  expect((await toolCalls(page)).map(call => call.arguments?.put)).toEqual([
    [{ ...rect, w: 120 }], [{ ...rect, w: 130 }],
  ])
})

test('checks all pages after a failed edit and saves only on explicit confirmation', async ({ page }) => {
  const moved = { ...note, x: 90 }
  const latest = { ...canvas, version: 4, snapshot: 'latest' }
  const { app } = await openApp(page, 'read_canvas', canvas, [
    { name: 'read_canvas', structuredContent: { ...latest, objects: [{ ...note, id: 'other' }], next_offset: 1 } },
    { name: 'read_canvas', arguments: { version: 4, offset: 1, snapshot: 'latest' },
      structuredContent: { ...latest, offset: 1, objects: [moved] } },
    { name: 'edit_canvas', arguments: { version: 4 },
      structuredContent: { ...canvas, version: 5, objects: [{ ...moved, text: 'Revised' }] } },
  ])
  const button = (name: string) => app.getByRole('button', { name, exact: true })
  await button(note.text).dblclick()
  const draft = app.getByRole('textbox', { name: 'Edit note' })
  await draft.fill('Revised')
  await button('Save').click()
  await button('Check latest').click()
  await expect(button('Save')).toBeEnabled()
  await expect(draft).toHaveValue('Revised')
  expect((await toolCalls(page)).map(call => call.name)).toEqual(['edit_canvas', 'read_canvas', 'read_canvas'])
  await button('Save').click()
  await expect(button('Revised')).toBeVisible()
  await expect(app.getByRole('region', { name: 'Canvas' })).toHaveAttribute('aria-busy', 'false')
  expect((await toolCalls(page)).at(-1)?.arguments).toEqual({
    canvas_id: canvas.canvas_id, version: 4, put: [{ ...moved, text: 'Revised' }],
  })
})

test('keeps drafts and blocks stale saves after conflicts, permission loss and read failures', async ({ page }) => {
  const original = { ...note, kind: 'text' }
  const latest = { ...canvas, version: 4, objects: [original] }
  const conflicts = [
    { ...latest, objects: [{ ...original, id: 'other' }] },
    { ...latest, objects: [note] },
    { ...latest, objects: [{ ...original, text: 'Updated' }] },
    { ...latest, objects: [{ ...original, locked: true }] },
    { ...latest, can_write: false },
  ]
  const { app } = await openApp(page, 'read_canvas', { ...canvas, objects: [original] },
    conflicts.map(structuredContent => ({ name: 'read_canvas', structuredContent })))
  const button = (name: string) => app.getByRole('button', { name, exact: true })
  await button(note.text).dblclick()
  const draft = app.getByRole('textbox', { name: 'Edit text' })
  await draft.fill('Revised')
  await button('Save').click()
  for (let i = 0; i <= conflicts.length; i++) {
    await button('Check latest').click()
    await expect(button('Check latest')).toBeEnabled()
    await expect(draft).toHaveValue('Revised')
    await expect(button('Save')).toBeDisabled()
    await draft.press('Control+Enter')
  }
  expect((await toolCalls(page)).filter(call => call.name === 'edit_canvas')).toHaveLength(1)
})
