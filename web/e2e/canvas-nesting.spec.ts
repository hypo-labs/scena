import { expect, test } from '@playwright/test'
import type { Board } from '../src/canvas/model'
import { chooseTool, withBoard } from './canvas-fixture'

test('places a canvas, edits the cover and keeps comments on the parent', async ({ page, request }) => {
  await withBoard(request, async (origin, parent) => {
    const api = origin + '/api/boards'
    const read = async (id: string): Promise<Board> => (await request.get(api + '/' + id)).json()
    const artifacts = []
    for (const [index, title] of ['First layout', 'Second layout'].entries()) {
      const published = await request.post(origin + '/api/publish', {
        data: { title, html: '<!doctype html><h1>' + title + '</h1>' },
      })
      expect(published.ok()).toBe(true)
      artifacts.push({ id: 'layout' + index, kind: 'artifact', x: index * 500, y: 0,
        w: 420, h: 340, review: (await published.json()).review_id })
    }
    const created = await request.post(api, { data: { title: 'Layouts', objects: artifacts } })
    const child = (await created.json()).id
    await page.goto(origin + '/boards/' + parent.id)
    await page.getByRole('button', { name: 'Add artifact' }).click()
    await page.getByRole('button', { name: 'Canvases', exact: true }).click()
    await page.getByRole('searchbox', { name: 'Search canvases' }).fill('lay')
    await page.getByRole('button', { name: 'Layouts', exact: true }).click()
    const card = page.locator('article[data-kind="canvas"]')
    await expect(card.frameLocator('iframe').getByText('First layout')).toBeVisible()
    await card.getByRole('button', { name: 'Open canvas' }).click()
    await expect(page).toHaveURL(origin + '/boards/' + child)
    expect(page.context().pages()).toHaveLength(1)
    await page.locator('article[data-object="layout1"]').click()
    await page.getByRole('button', { name: 'Style', exact: true }).click()
    await page.getByRole('button', { name: 'Set as canvas cover' }).click()
    await expect.poll(async () => (await read(child)).objects[1]?.cover).toBe(true)
    await page.getByRole('button', { name: 'Back to Canvas QA' }).click()
    await expect(page).toHaveURL(origin + '/boards/' + parent.id)
    await expect(card.frameLocator('iframe').getByText('Second layout')).toBeVisible()
    await card.click()
    await page.getByRole('button', { name: 'Comment on selection' }).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Review these layouts')
    await page.getByRole('button', { name: 'Post comment' }).click()
    const placement = (await read(parent.id)).objects[0]!
    await expect.poll(async () => (await read(parent.id)).objects[1]).toMatchObject({
      kind: 'thread', anchor: placement.id, messages: [{ text: 'Review these layouts' }],
    })
    expect((await read(child)).objects).toHaveLength(2)
    const state = await read(child)
    await request.post(api + '/' + child, { data: { version: state.version, remove: ['layout1'] } })
    await page.reload()
    await expect(card.frameLocator('iframe').getByText('First layout')).toBeVisible()
  })
})

test('reads only visible covers, skips descendants and unloads previews when panning', async ({ page, request }) => {
  await withBoard(request, async (origin, parent) => {
    const api = origin + '/api/boards'
    const create = async (title: string, objects: object[] = []) =>
      (await (await request.post(api, { data: { title, objects } })).json()).id as string
    const card = (board: string, x: number) => ({ kind: 'canvas', id: board, board, x, y: 0, w: 420, h: 300 })
    const grandchild = await create('Grandchild')
    const empty = await create('No artifacts', [card(grandchild, 0)])
    const published = await request.post(origin + '/api/publish', { data: { title: 'Cover', html: '<!doctype html><h1>Preview</h1>' } })
    const child = await create('Child', [{ kind: 'artifact', id: 'a', review: (await published.json()).review_id, x: 0, y: 0, w: 400, h: 300 }])
    const calls: string[] = []
    page.on('request', req => { if (req.url().startsWith(api + '/') && !req.url().startsWith(api + '/' + parent.id)) calls.push(req.url()) })
    await page.goto(origin + '/boards/' + parent.id)
    await expect(page.getByRole('button', { name: 'Add artifact' })).toBeVisible()
    const seed = await request.post(api + '/' + parent.id, { data: { version: parent.version, put: [card(child, 150), card(empty, 2150)] } })
    expect(seed.ok()).toBe(true)
    await expect(page.locator('iframe')).toHaveCount(1)
    expect(calls).toEqual([api + '/' + child + '/cover'])
    await page.mouse.move(500, 350)
    await page.mouse.wheel(2000, 0)
    await expect(page.getByText('No cover artifact')).toBeVisible()
    await expect(page.locator('iframe')).toHaveCount(0)
    expect(calls).toEqual([api + '/' + child + '/cover', api + '/' + empty + '/cover'])
  })
})

test('keeps marks attached when a canvas moves and skips tiny covers', async ({ page, request }) => {
  await withBoard(request, async (origin, parent) => {
    const api = origin + '/api/boards'
    const child = await request.post(api, { data: { title: 'Detail' } })
    const board = (await child.json()).id
    const tiny = await request.post(api, { data: { title: 'Tiny' } })
    const small = (await tiny.json()).id
    const card = { kind: 'canvas', id: 'detail', board, x: 0, y: 0, w: 430, h: 300 }
    const seed = await request.post(api + '/' + parent.id, { data: { version: parent.version,
      put: [card, { ...card, id: 'small', board: small, x: 540, w: 100, h: 80 }] } })
    expect(seed.ok()).toBe(true)
    const covers: string[] = []
    page.on('request', req => { if (req.url().endsWith('/cover')) covers.push(req.url()) })
    await page.goto(origin + '/boards/' + parent.id)
    await expect(page.getByText('Detail', { exact: true })).toBeVisible()
    const item = page.locator('[data-object="detail"]')
    const box = (await item.boundingBox())!
    await chooseTool(page, 'Rectangle')
    const drag = async (x: number, y: number, dx: number, dy: number) => {
      await page.mouse.move(box.x + x, box.y + y)
      await page.mouse.down()
      await page.mouse.move(box.x + x + dx, box.y + y + dy, { steps: 6 })
      await page.mouse.up()
    }
    await drag(60, 80, 100, 70)
    const rect = page.locator('g[data-kind="rect"]')
    const before = (await rect.boundingBox())!
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    await drag(290, 180, 50, 30)
    await expect.poll(async () => (await rect.boundingBox())?.x).toBeCloseTo(before.x + 50, 0)
    const read = async (): Promise<Board> => (await request.get(api + '/' + parent.id)).json()
    await expect.poll(async () => (await read()).objects[0]?.x).toBe(50)
    expect((await read()).objects[2]).toMatchObject({ kind: 'rect', anchor: 'detail', x: 60, y: 80 })
    expect(covers).toEqual([api + '/' + board + '/cover'])
  })
})
