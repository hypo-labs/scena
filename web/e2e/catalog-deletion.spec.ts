import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { withBoard } from './canvas-fixture'
import type { Board } from '../src/canvas/model'

test('deletes artifacts and canvases from Home, including Reviews and the compact list', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const publish = async (title: string) => {
      const response = await request.post(origin + '/api/publish', { data: { title, html: '<!doctype html><h1>Fixture</h1>' } })
      expect(response.ok()).toBe(true)
      return await response.json() as { review_id: string, revision: string }
    }
    const gallery = await publish('Gallery artifact')
    const review = await publish('Discussed artifact')
    const thread = await request.post(origin + '/api/reviews/' + review.review_id + '/threads', { data: {
      attempt: randomUUID(), revision: review.revision, body: 'Fixture feedback',
      target: { anchor: 'heading', label: 'Heading', quote: '', before: '', after: '', truncated: false },
    } })
    expect(thread.ok()).toBe(true)
    await page.goto(origin)
    await page.getByRole('button', { name: 'Options for Gallery artifact' }).click()
    await page.getByRole('menuitem', { name: 'Delete artifact' }).click()
    let dialog = page.getByRole('dialog', { name: 'Delete artifact?' })
    await expect(dialog).toContainText('Gallery artifact')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByRole('link', { name: 'Gallery artifact', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Options for Gallery artifact' }).click()
    await page.getByRole('menuitem', { name: 'Delete artifact' }).click()
    const path = '**/api/reviews/' + gallery.review_id + '/delete'
    await page.route(path, route => route.fulfill({ status: 503 }))
    await dialog.getByRole('button', { name: 'Delete artifact' }).click()
    await expect(dialog.getByRole('alert')).toContainText('Could not delete')
    await page.unroute(path)
    await dialog.getByRole('button', { name: 'Delete artifact' }).click()
    await expect(page.getByRole('link', { name: 'Gallery artifact', exact: true })).toHaveCount(0)
    expect((await request.get(origin + '/api/reviews/' + gallery.review_id)).status()).toBe(404)
    await page.getByRole('button', { name: /^Reviews/ }).click()
    await page.getByRole('button', { name: 'Options for Discussed artifact' }).click()
    await page.getByRole('menuitem', { name: 'Delete artifact' }).click()
    await dialog.getByRole('button', { name: 'Delete artifact' }).click()
    await expect(page.getByRole('link', { name: 'Discussed artifact', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: /^Artifacts/ }).click()
    await page.getByRole('button', { name: 'Compact list' }).click()
    await page.getByRole('button', { name: 'Options for ' + board.title }).click()
    await page.getByRole('menuitem', { name: 'Delete canvas' }).click()
    dialog = page.getByRole('dialog', { name: 'Delete canvas?' })
    await expect(dialog).toContainText(board.title)
    await dialog.getByRole('button', { name: 'Delete canvas' }).click()
    await expect(page.getByRole('link', { name: board.title, exact: true })).toHaveCount(0)
    expect((await request.get(origin + '/api/boards/' + board.id)).status()).toBe(404)
  })
})

test('deletes resource cards globally and leaves a deleted canvas through its parent', async ({ page, request }) => {
  await withBoard(request, async (origin, parent) => {
    const api = origin + '/api/boards'
    const create = async (title: string) => (await (await request.post(api, { data: { title } })).json()).id as string
    const child = await create('Child canvas')
    const nested = await create('Nested canvas')
    const publication = await request.post(origin + '/api/publish', { data: { title: 'Prototype', html: '<!doctype html><h1>Fixture</h1>' } })
    const review = (await publication.json()).review_id as string
    const artifact = { id: 'artifact', kind: 'artifact', review, x: 0, y: 0, w: 380, h: 240 }
    const canvas = (id: string, board: string, x: number) => ({ id, board, kind: 'canvas', x, y: 0, w: 320, h: 230 })
    const seed = await request.post(api + '/' + parent.id, { data: {
      version: parent.version, put: [artifact, canvas('child', child, 450), canvas('nested', nested, 850)],
    } })
    expect(seed.ok()).toBe(true)
    expect((await request.post(api + '/' + child, { data: { version: 1, put: [artifact] } })).ok()).toBe(true)
    await page.setViewportSize({ width: 1400, height: 850 })
    await page.goto(origin + '/boards/' + parent.id)
    await page.locator('[data-object="artifact"]').getByRole('button', { name: 'Artifact actions for Prototype' }).click()
    await page.getByRole('menuitem', { name: 'Delete artifact' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete artifact' }).click()
    await expect(page.locator('[data-object="artifact"]')).toHaveCount(0)
    const childState = await (await request.get(api + '/' + child)).json() as Board
    expect(childState.objects).toEqual([])
    const nestedCard = page.locator('[data-object="nested"]')
    await nestedCard.getByRole('button', { name: 'Options for Nested canvas' }).click()
    await page.getByRole('menuitem', { name: 'Delete canvas' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete canvas' }).click()
    await expect(nestedCard).toHaveCount(0)
    await page.locator('[data-object="child"]').getByRole('button', { name: 'Open canvas' }).click()
    await expect(page).toHaveURL(origin + '/boards/' + child)
    await page.getByRole('button', { name: 'Options for Child canvas' }).click()
    await page.getByRole('menuitem', { name: 'Delete canvas' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete canvas' }).click()
    await expect(page).toHaveURL(origin + '/boards/' + parent.id)
    await expect(page.locator('[data-object="child"]')).toHaveCount(0)
    await page.getByRole('button', { name: 'Options for Canvas QA' }).click()
    await page.getByRole('menuitem', { name: 'Delete canvas' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Delete canvas' }).click()
    await expect(page).toHaveURL(origin + '/')
  })
})
