import { expect, test, type Locator } from '@playwright/test'
import { openMore, withBoard } from './canvas-fixture'

async function expectPrimaryColors(button: Locator, state: 'disabled' | 'expanded') {
  const colors = await button.evaluate((element, state) => {
    const probe = document.createElement('span')
    probe.style.color = state === 'disabled' ? 'var(--margin-on-disabled-action)' : 'var(--margin-on-action)'
    probe.style.backgroundColor = state === 'disabled' ? 'var(--margin-disabled-action)' : 'var(--margin-primary-pressed)'
    element.append(probe)
    const { color, backgroundColor } = getComputedStyle(probe)
    probe.remove()
    return { color, backgroundColor }
  }, state)
  await expect(button).toHaveCSS('color', colors.color)
  await expect(button).toHaveCSS('background-color', colors.backgroundColor)
}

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

test('keeps Home and canvas typography and action colors consistent in both themes', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.goto(origin)
      const title = page.getByRole('heading', { name: 'Artifacts', exact: true })
      await expect(title).toHaveCSS('font-family', /Fraunces/)
      await expect(title).toHaveCSS('font-weight', '500')
      const card = page.getByRole('link', { name: board.title, exact: true })
      await expect(card).toHaveCSS('font-size', '18px')
      await expect(card).toHaveCSS('font-weight', '650')
      await page.getByRole('button', { name: /^Color theme/ }).click()
      const choice = page.getByRole('menuitemradio', { name: 'Automatic' })
      await expect(choice).toHaveCSS('font-size', '14px')
      await page.keyboard.press('Escape')

      await page.getByRole('button', { name: 'Import HTML' }).click()
      const dialog = page.getByRole('dialog', { name: 'Import HTML' })
      await expect(dialog).toHaveCSS('padding', '20px')
      await expect(dialog.getByRole('heading')).toHaveCSS('font-size', '26.4px')
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveCSS('font-size', '14px')
      const submit = dialog.getByRole('button', { name: 'Import', exact: true })
      await expect(submit).toBeDisabled()
      await expectPrimaryColors(submit, 'disabled')
      await page.keyboard.press('Escape')
      await page.setViewportSize({ width: 390, height: 844 })
      await expect(title).toHaveCSS('font-size', '42px')
      await page.setViewportSize({ width: 1280, height: 844 })

      await page.goto(origin + '/boards/' + board.id)
      await expect(page.getByRole('heading', { name: 'Empty canvas' })).toHaveCSS('font-size', '26.4px')
      const add = page.getByRole('button', { name: 'Add artifact' })
      await add.click()
      await expect(add).toHaveAttribute('aria-expanded', 'true')
      await expectPrimaryColors(add, 'expanded')
      await page.keyboard.press('Escape')
      const panel = await openMore(page)
      await expect(panel.getByRole('heading', { name: 'More tools' })).toHaveCSS('font-size', '18px')
      await expect(panel.getByRole('heading', { name: 'More tools' })).toHaveCSS('font-weight', '650')
    }
  })
})

test('maintains readable text on panels, fields and interactive backgrounds', async ({ page, request }) => {
  await withBoard(request, async origin => {
    await page.goto(origin)
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
      const failures = await page.evaluate(() => {
        // Read resolved sRGB values so the check covers aliases and light-dark().
        const probe = document.createElement('span')
        document.body.append(probe)
        function luminance(token: string) {
          probe.style.color = 'var(--margin-' + token + ', transparent)'
          const color = getComputedStyle(probe).color
          if (!color.startsWith('rgb(')) throw Error('Missing or non-opaque color ' + token)
          return color.match(/\d+/g)!.reduce((sum, channel, i) => {
            const c = Number(channel) / 255
            const linear = c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4
            return sum + linear * [.2126, .7152, .0722][i]!
          }, 0)
        }
        const failures: string[] = []
        function check(text: string, backgrounds: string[]) {
          const ink = luminance(text)
          for (const surface of backgrounds) {
            const paper = luminance(surface)
            if ((Math.max(ink, paper) + .05) / (Math.min(ink, paper) + .05) < 4.5) failures.push(text + ' on ' + surface)
          }
        }
        for (const ink of ['text', 'muted', 'danger', 'action']) check(ink, ['paper', 'field', 'panel', 'hover', 'active', 'pressed'])
        check('rust', ['paper', 'panel', 'hover'])
        check('on-action', ['action', 'primary-hover', 'primary-pressed', 'danger', 'danger-hover'])
        check('danger', ['warning'])
        check('on-disabled-action', ['disabled-action'])
        probe.remove()
        return failures
      })
      expect(failures, colorScheme).toEqual([])
    }
  })
})
