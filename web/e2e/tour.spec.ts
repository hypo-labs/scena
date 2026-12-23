import { expect, test } from '@playwright/test'
import { withBoard } from './canvas-fixture'

test('canvas tour follows a manual area comment and leaves the draft intact on Escape', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await page.setViewportSize({ width: 1180, height: 820 })
    await page.goto(origin + '/boards/' + board.id)
    await button('Start tour').click()
    const card = page.getByRole('region', { name: 'Canvas tour' })
    await expect(card).toContainText('Start with the layout')
    const area = button('Comment area')
    await area.press('Enter')
    await expect(card).toContainText('Mark an area')
    const picker = page.getByRole('group', { name: 'Select an area' })
    await picker.press('Enter')
    await picker.press('Enter')
    const field = page.getByRole('textbox', { name: 'Comment', exact: true })
    await expect(card).toContainText('Post a canvas note')
    await field.fill('Explain this layout.')
    await field.press('Escape')
    await expect(card).toBeHidden()
    await expect(field).toHaveValue('Explain this layout.')
    const api = origin + '/api/boards/' + board.id
    expect((await (await request.get(api)).json()).objects).toEqual([])
    expect((await (await request.get(api + '/requests')).json()).requests).toEqual([])
    await button('Post comment').click()
    await expect(page.getByText('Explain this layout.', { exact: true })).toBeVisible()
    await page.reload()
    await expect(area).toBeVisible()
    await expect(card).toBeHidden()
  })
})

test('existing visitors can skip each tour independently on a private host', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const published = await request.post(origin + '/api/publish', { data: {
      title: 'Tour', html: '<!doctype html><h1>Launch</h1>',
    } })
    const { review_id } = await published.json()
    await page.addInitScript(() => localStorage.setItem('scena/display-name', 'Reviewer'))
    for (const path of ['/boards/' + board.id, '/reviews/' + review_id]) {
      await page.goto(origin + path)
      await page.getByRole('button', { name: 'Skip tour' }).click()
      await page.reload()
      await expect(page.getByRole('button', { name: /Comment area|Expand review controls/ })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Start tour' })).toBeHidden()
    }
  })
})

test.describe('tablet canvas tour', () => {
  test.use({ hasTouch: true, viewport: { width: 1180, height: 820 } })
  test('continues from a canvas note to a real HTML target', async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      const published = await request.post(origin + '/api/publish', { data: {
        title: 'Launch', html: '<!doctype html><button id="launch" data-scena-anchor>Launch</button>',
      } })
      const { review_id: review } = await published.json()
      const api = origin + '/api/boards/' + board.id
      const card = { id: 'launch', kind: 'artifact', review, x: 20, y: 20, w: 700, h: 500 }
      expect((await request.post(api, { data: { version: board.version, put: [card] } })).ok()).toBe(true)
      await page.goto(origin + '/boards/' + board.id)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const guide = page.getByRole('region', { name: 'Canvas tour' })
      await expect(button('Comment on artifact')).toBeEnabled()
      await button('Start tour').tap()
      await button('Comment area').tap()
      await page.mouse.move(110, 230)
      await page.mouse.down()
      await page.mouse.move(200, 290)
      await page.mouse.up()
      const field = page.getByRole('textbox', { name: 'Comment', exact: true })
      await field.fill('Check this area.')
      await button('Post comment').tap()
      await expect(guide).toContainText('Return to the canvas')
      await button('Close thread').tap()
      await expect(guide).toContainText('Comment on the HTML')
      await button('Comment on artifact').tap()
      await expect(guide).toContainText('Select the element')
      await expect(button('Select element')).toHaveAttribute('aria-busy', 'false')
      await button('Select element').tap()
      await expect(guide).toContainText('Comment on the HTML')
      await button('Exit preview').tap()
      await expect(guide).toContainText('Comment on the HTML')
      await button('Comment on artifact').tap()
      await expect(button('Select element')).toHaveAttribute('aria-busy', 'false')
      await page.frameLocator('iframe').locator('#launch').tap()
      await field.fill('Check this button.')
      await button('Choose delivery').tap()
      await expect(guide).toContainText('Check before posting')
      await button('Post comment').tap()
      await expect(guide).toContainText('Follow the conversation')
      await button('Finish tour').tap()
      expect((await (await request.get(api + '/requests')).json()).requests).toEqual([])
    })
  })
})
