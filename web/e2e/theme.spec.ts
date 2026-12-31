import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { withHosted } from './hosted-fixture'
import { expect, test, type Locator, type Page } from '@playwright/test'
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
      const title = page.getByRole('heading', { name: 'Home', exact: true })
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

// These semantic pairs are the public color contract. The browser resolves
// aliases, CSS layers and light-dark() against the actual served stylesheet.
const surfaces = ['paper', 'field', 'panel', 'hover', 'active', 'pressed'] as const
const contrast = {
  text: surfaces,
  muted: surfaces,
  danger: [...surfaces, 'warning'],
  action: surfaces,
  rust: ['paper', 'panel', 'hover'],
  'on-action': ['action'],
  'primary-ink': ['primary-fill', 'primary-hover', 'primary-selected', 'primary-pressed'],
  'danger-ink': ['danger-fill', 'danger-hover', 'danger-pressed'],
  'on-disabled-action': ['disabled-action'],
  focus: surfaces,
  'field-border': ['paper', 'field', 'panel'],
} as const

async function contrastFailures(page: Page, mode: 'light' | 'dark') {
  return page.evaluate(({ pairs, mode }) => {
    const probe = document.createElement('span')
    document.body.append(probe)
    type Token = keyof typeof contrast | (typeof contrast)[keyof typeof contrast][number]
    function luminance(token: Token) {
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
    for (const text of Object.keys(pairs) as (keyof typeof contrast)[]) {
      const ink = luminance(text)
      for (const surface of pairs[text]) {
        const paper = luminance(surface)
        const ratio = (Math.max(ink, paper) + .05) / (Math.min(ink, paper) + .05)
        const minimum = text === 'focus' || text === 'field-border' ? 3 : 4.5
        if (ratio < minimum) failures.push(mode + ': ' + text + ' on ' + surface + ' ' + ratio.toFixed(3))
      }
    }
    probe.remove()
    return failures
  }, { pairs: contrast, mode })
}

test('diagnoses partial themes by mode, role, state and contrast', async ({ page, request }, info) => {
  const css = info.outputPath('partial.css')
  writeFileSync(css, ':root { --margin-focus: var(--margin-paper); --margin-danger: var(--margin-pressed) }')
  await withHosted(request, async origin => {
    await page.goto(origin)
    for (const mode of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: mode })
      await expect(page.locator('html')).toHaveAttribute('data-theme', mode)
      expect(await contrastFailures(page, mode)).toEqual(expect.arrayContaining([
        mode + ': focus on paper 1.000', mode + ': danger on pressed 1.000',
      ]))
    }
  }, css)
})

const themes = { Scena: undefined, Orbit: fileURLToPath(new URL('../../deploy/theme/orbit/theme.json', import.meta.url)) }
for (const [name, file] of Object.entries(themes)) {
  test(`${name} maintains readable text on panels, fields and interactive backgrounds`, async ({ page, request }) => {
    await withHosted(request, async origin => {
      await page.goto(origin)
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme })
        await expect(page.locator('html')).toHaveAttribute('data-theme', colorScheme)
        const failures = await contrastFailures(page, colorScheme)
        expect(failures, colorScheme).toEqual([])
      }
    }, file)
  })
}

test('single and bulk delete confirmations use destructive button states', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.goto(origin)
    await page.evaluate(() => {
      for (const [state, color] of Object.entries({ fill: '#620000', hover: '#780000', pressed: '#900000', ink: '#fffafa' })) {
        document.documentElement.style.setProperty('--margin-danger-' + state, color)
      }
    })
    await page.getByRole('button', { name: 'Options for ' + board.title }).click()
    await page.getByRole('menuitem', { name: 'Delete canvas' }).click()
    const dialog = page.getByRole('dialog')
    const single = dialog.getByRole('button', { name: 'Delete canvas' })
    await page.mouse.move(0, 0)
    await expect(single).toHaveCSS('background-color', 'rgb(98, 0, 0)')
    await expect(single).toHaveCSS('color', 'rgb(255, 250, 250)')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await page.getByRole('button', { name: 'Select items' }).click()
    await page.getByRole('button', { name: 'Select ' + board.title }).click()
    await page.getByRole('button', { name: 'Delete selected items' }).click()
    const bulk = page.getByRole('button', { name: 'Delete 1 canvas' })
    await page.mouse.move(0, 0)
    await expect(bulk).toHaveCSS('background-color', 'rgb(98, 0, 0)')
    await bulk.hover()
    await expect(bulk).toHaveCSS('background-color', 'rgb(120, 0, 0)')
    let resume!: () => void
    const gate = new Promise<void>(resolve => { resume = resolve })
    await page.route('**/api/boards/*/delete', async route => {
      await gate
      await route.fulfill({ status: 503 })
    })
    try {
      await page.mouse.down()
      await expect(bulk).toHaveCSS('background-color', 'rgb(144, 0, 0)')
      await page.mouse.up()
      const busy = page.getByRole('button', { name: 'Deleting…' })
      await expect(busy).toBeDisabled()
      await expectPrimaryColors(busy, 'disabled')
    } finally {
      resume()
    }
    await expect(page.getByRole('alert')).toContainText('Confirmed 0 of 1')
  })
})
