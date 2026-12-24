import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { chooseThreads, chooseTool, withBoard } from './canvas-fixture'

const camera = async (page: Page) => page.locator('.canvas-world').evaluate(element => {
  const transform = new DOMMatrixReadOnly(getComputedStyle(element).transform)
  return { x: -transform.e / transform.a, y: -transform.f / transform.a, zoom: transform.a }
})
async function command(page: Page, name: string) {
  await page.getByRole('main', { name: 'Canvas workspace' }).focus()
  await page.keyboard.press('Control+/')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await palette.getByRole('searchbox').fill(name)
  await palette.getByRole('button', { name, exact: true }).click()
}

test('searches frame names and labels, lists objects and navigates through bound arrows', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    expect((await request.post(api, { data: { version: board.version, put: [
      { id: 'one', kind: 'rect', x: 0, y: 0, w: 160, h: 100, text: 'Payment accepted' },
      { id: 'two', kind: 'diamond', x: 1600, y: 100, w: 160, h: 100, text: 'Payment rejected' },
      { id: 'frame', kind: 'frame', x: 2000, y: 100, w: 300, h: 250, text: 'Review notes' },
      { id: 'edge', kind: 'arrow', x: 80, y: 50, w: 1600, h: 100, from: 'one', to: 'two', points: [[0, 0], [1600, 100]] },
    ] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const workspace = page.getByRole('main', { name: 'Canvas workspace' })
    await page.getByRole('navigation', { name: 'Canvas tools' }).waitFor()
    await workspace.focus()
    await page.keyboard.press('Control+f')
    const panel = page.getByRole('region', { name: 'Search canvas' })
    const input = panel.getByRole('searchbox')
    await input.fill('payment')
    await expect(panel.getByText('1 of 2 matches')).toBeVisible()
    await input.press('Enter')
    await expect(page.locator('[data-object="one"][data-kind="rect"]')).toBeInViewport()
    await panel.getByRole('button', { name: 'Next match' }).click()
    await expect(panel.getByText('2 of 2 matches')).toBeVisible()
    const last = await camera(page)
    await panel.getByRole('button', { name: 'Previous match' }).click()
    expect((await camera(page)).x).toBeLessThan(last.x)
    await input.fill('none')
    await expect(panel.getByText('No matches')).toBeVisible()
    await input.fill('review notes')
    await expect(panel.getByText('1 of 1 matches')).toBeVisible()
    await input.press('Escape')
    await expect(panel).toBeHidden()
    await command(page, 'Canvas objects')
    const list = page.getByRole('region', { name: 'Canvas objects' })
    await list.getByRole('button', { name: 'Payment accepted Rectangle' }).click()
    await list.getByRole('button', { name: 'Close canvas objects' }).click()
    await workspace.focus()
    await page.keyboard.press('Alt+ArrowRight')
    await expect.poll(async () => (await camera(page)).x).toBeGreaterThan(1000)
  })
})

test('moves the camera through a minimap and right drag, and keeps zoom shortcuts and view modes usable', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const api = origin + '/api/boards/' + board.id
    expect((await request.post(api, { data: { version: board.version, put: [
      { id: 'left', kind: 'rect', x: -500, y: 0, w: 120, h: 100 },
      { id: 'right', kind: 'rect', x: 1400, y: 800, w: 120, h: 100 },
    ] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    await command(page, 'Minimap')
    const minimap = page.getByRole('region', { name: 'Minimap' })
    const map = minimap.getByRole('application', { name: 'Minimap viewport' })
    const worldBefore = await camera(page)
    await map.press('ArrowRight')
    expect((await camera(page)).x).toBeGreaterThan(worldBefore.x)
    const mini = (await map.boundingBox())!
    await page.mouse.move(mini.x + mini.width / 2, mini.y + mini.height / 2)
    await page.mouse.wheel(0, -400)
    await expect.poll(async () => (await camera(page)).zoom).toBeGreaterThan(worldBefore.zoom)
    await map.click({ position: { x: 20, y: 30 } })
    const before = await camera(page)
    await page.mouse.move(600, 300)
    await page.mouse.down({ button: 'right' })
    await page.mouse.move(700, 360, { steps: 6 })
    await page.mouse.up({ button: 'right' })
    expect((await camera(page)).x).toBeLessThan(before.x)
    await expect(page.getByRole('dialog', { name: 'Canvas actions' })).toBeHidden()
    await minimap.getByRole('button', { name: 'Close minimap' }).click()
    await command(page, 'Zoom to 3000%')
    expect((await camera(page)).zoom).toBe(30)
    await page.getByRole('main', { name: 'Canvas workspace' }).focus()
    await page.keyboard.press('Control+0')
    expect((await camera(page)).zoom).toBe(1)
    await command(page, 'View mode')
    await expect(page.getByRole('button', { name: 'Shapes tools' })).toBeDisabled()
    await page.getByRole('main', { name: 'Canvas workspace' }).focus()
    await page.keyboard.press('r')
    await expect(page.getByRole('main')).toHaveAttribute('data-tool', 'select')
    await page.getByRole('button', { name: 'Exit view mode' }).click()
    await expect(page.getByRole('button', { name: 'Shapes tools' })).toBeEnabled()
    await command(page, 'Zen mode')
    await expect(page.getByRole('navigation', { name: 'Canvas tools' })).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('navigation', { name: 'Canvas tools' })).toBeVisible()
    await page.getByRole('main', { name: 'Canvas workspace' }).focus()
    await page.keyboard.press('Shift+/')
    const shortcuts = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
    await shortcuts.getByRole('searchbox').fill('Undo')
    await expect(shortcuts.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled()
    await page.keyboard.press('Escape')
  })
})

test('persists grid preferences and snaps a shape while leaving normal selection and lasso available', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    await page.goto(origin + '/boards/' + board.id)
    await command(page, 'Canvas preferences')
    const settings = page.getByRole('region', { name: 'Canvas preferences' })
    await settings.getByLabel('Grid spacing').selectOption('32')
    await settings.getByLabel('Snap step').selectOption('32')
    await settings.getByLabel('Snap to grid').check()
    await settings.getByLabel('Show grid').uncheck()
    await settings.getByRole('button', { name: 'Close canvas preferences' }).click()
    const workspace = page.getByRole('main', { name: 'Canvas workspace' })
    await expect(workspace).toHaveCSS('background-image', 'none')
    await page.reload()
    await expect(workspace).toHaveCSS('background-image', 'none')
    await chooseTool(page, 'Rectangle')
    await page.mouse.move(257, 223)
    await page.mouse.down()
    await page.mouse.move(400, 341, { steps: 8 })
    await page.mouse.up()
    const read = async () => (await (await request.get(api)).json()).objects
    await expect.poll(async () => (await read()).length).toBe(1)
    const [shape] = await read()
    expect(shape.x % 32).toBe(0)
    expect(shape.y % 32).toBe(0)
    expect(shape.w % 32).toBe(0)
    expect(shape.h % 32).toBe(0)
    await workspace.focus()
    await page.keyboard.press('q')
    await expect(workspace).toHaveAttribute('data-tool', 'lasso')
    await page.mouse.move(180, 170)
    await page.mouse.down()
    for (const point of [[470, 170], [470, 410], [180, 410], [180, 170]]) {
      await page.mouse.move(point[0]!, point[1]!, { steps: 6 })
    }
    await page.mouse.up()
    await expect(page.getByRole('group', { name: 'Selection tools' })).toBeVisible()
  })
})


test('navigates to the nearest visible flowchart node even without a binding', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const nodes = [{ id: 'start', kind: 'rect', x: 0, y: 0, w: 100, h: 80 }, { id: 'near', kind: 'diamond', x: 240, y: 0, w: 100, h: 80 }, { id: 'far', kind: 'rect', x: 620, y: 0, w: 100, h: 80 }]
    expect((await request.post(api, { data: { version: board.version, put: [...nodes, { id: 'linked', kind: 'arrow', from: 'start', to: 'far', x: 100, y: 40, w: 520, h: 0, points: [[0, 0], [520, 0]] }] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    await page.locator('[data-object="start"]').click()
    await page.getByRole('main', { name: 'Canvas workspace' }).focus()
    await page.keyboard.press('Alt+ArrowRight')
    await expect(page.locator('.canvas-selection[data-object="near"]')).toHaveCount(1)
    await page.keyboard.press('Alt+ArrowRight')
    await expect(page.locator('.canvas-selection[data-object="far"]')).toHaveCount(1)
  })
})

test('hides delete controls for an editor reading a canvas in View mode', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Comment area', exact: true }).press('Enter')
    const picker = page.getByRole('group', { name: 'Select an area' })
    await picker.press('Enter')
    await picker.press('ArrowRight')
    await picker.press('Enter')
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Keep this thread')
    await page.getByRole('button', { name: 'Post comment' }).click()
    const discussion = page.getByRole('complementary', { name: /Canvas thread/ })
    await expect(discussion.getByRole('button', { name: 'Delete thread' })).toBeVisible()
    await discussion.getByRole('button', { name: 'Close thread' }).click()
    await command(page, 'View mode')
    await page.getByRole('button', { name: 'Thread 1', exact: true }).click()
    await expect(discussion).toContainText('Keep this thread')
    await expect(discussion.getByRole('button', { name: /^Delete/ })).toHaveCount(0)
  })
})

test('opens an HTML conversation read-only from the canvas inbox in View mode', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const author = randomUUID()
    await page.addInitScript(key => localStorage.setItem('scena/author-key', key), author)
    const published = await request.post(origin + '/api/publish', { data: {
      title: 'Checkout', html: '<!doctype html><button id="buy" data-scena-anchor>Confirm purchase</button>',
    } })
    const { review_id: review, revision } = await published.json()
    const comment = await request.post(origin + '/api/reviews/' + review + '/threads', {
      headers: { origin, 'X-Scena-Author': author },
      data: { revision, attempt: randomUUID(), body: 'Keep this purchase button',
        target: { anchor: 'buy', label: 'Confirm purchase', quote: 'Confirm purchase', before: '', after: '', truncated: false } },
    })
    expect(comment.ok()).toBe(true)
    expect((await request.post(origin + '/api/boards/' + board.id, { data: { version: board.version, put: [
      { id: 'checkout', kind: 'artifact', review, x: 20, y: 20, w: 700, h: 500 },
    ] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const dialog = page.locator('.canvas-review-overlay dialog')
    const openThread = async () => {
      await chooseThreads(page)
      await page.getByRole('button', { name: /Checkout.*Keep this purchase button/ }).click()
      await expect(dialog.getByRole('article')).toContainText('Keep this purchase button')
    }
    await openThread()
    await expect(dialog.getByRole('button', { name: 'Delete comment' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Delete thread' }).click()
    await expect(dialog.getByRole('heading', { name: 'Delete thread?' })).toBeVisible()
    await command(page, 'View mode')
    await expect(dialog.getByRole('heading', { name: 'Delete thread?' })).toHaveCount(0)
    await expect(dialog.getByRole('article')).toContainText('Keep this purchase button')
    await dialog.getByRole('button', { name: 'Close inbox' }).click()
    await openThread()
    await expect(dialog.getByRole('button', { name: /Delete|Resolve|Replace attachment/ })).toHaveCount(0)
    await expect(dialog.getByRole('textbox', { name: 'Reply' })).toHaveCount(0)
  })
})
