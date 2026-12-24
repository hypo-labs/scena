import { expect, test } from '@playwright/test'
import { withBoard } from './canvas-fixture'

test('shares the theme across the canvas and catalog and returns to system colors', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const canvas = origin + '/boards/' + board.id
    const menu = page.getByRole('button', { name: /^Color theme/ })
    const stage = page.locator('.canvas-stage')
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto(canvas)
    await expect(stage).toHaveCSS('background-color', 'rgb(250, 249, 246)')
    await menu.click()
    await expect(page.getByRole('menuitemradio', { name: 'Automatic' })).toBeChecked()
    await expect(page.getByRole('menuitemradio', { name: 'Automatic' }).locator('.lucide-check')).toHaveCSS('width', '16px')
    await page.getByRole('menuitemradio', { name: 'Dark' }).click()
    await expect(stage).toHaveCSS('background-color', 'rgb(33, 30, 27)')
    await page.goto(origin)
    await menu.click()
    await expect(page.getByRole('menuitemradio', { name: 'Dark' })).toBeChecked()
    await page.getByRole('menuitemradio', { name: 'Automatic' }).click()
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
    await page.goto(canvas)
    await expect(stage).toHaveCSS('background-color', 'rgb(250, 249, 246)')
    await page.emulateMedia({ colorScheme: 'dark' })
    await expect(stage).toHaveCSS('background-color', 'rgb(33, 30, 27)')
  })
})
