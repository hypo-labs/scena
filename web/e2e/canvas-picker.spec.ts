import { expect, test } from '@playwright/test'
import { withBoard } from './canvas-fixture'

test('retries in the artifact picker without losing the search or keyboard focus', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await request.post(origin + '/api/publish', { data: { title: 'Cutover plan', html: '<!doctype html><p>Ready</p>' } })
    await page.goto(origin + '/boards/' + board.id)
    const add = page.getByRole('button', { name: 'Add artifact' })
    await expect(add).toBeVisible()
    await page.route('**/api/reviews', route => route.fulfill({ status: 503 }), { times: 1 })
    await add.click()
    const search = page.getByRole('searchbox', { name: 'Search artifacts' })
    await search.fill('cutover')
    await page.getByRole('button', { name: 'Try again' }).press('Enter')
    await expect(search).toHaveValue('cutover')
    await expect(search).toBeFocused()
    await page.getByRole('button', { name: 'Cutover plan' }).click()
    await expect(page.locator('article[data-kind="artifact"]')).toHaveCount(1)
  })
})
