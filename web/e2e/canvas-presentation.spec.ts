import { expect, test } from '@playwright/test'
import type { APIRequestContext, Locator } from '@playwright/test'
import type { Board, CanvasObject } from '../src/canvas/model'
import { withBoard } from './canvas-fixture'

async function artifact(request: APIRequestContext, origin: string, id: string, x: number, y: number, html: string): Promise<CanvasObject> {
  const response = await request.post(origin + '/api/publish', { data: { title: id, html: '<!doctype html>' + html } })
  expect(response.ok()).toBe(true)
  const { review_id: review } = await response.json() as { review_id: string }
  return { id, kind: 'artifact', review, text: id, x, y, w: 360, h: 240 }
}

function edge(id: string, from: string, to?: string, kind: 'connection' | 'arrow' = 'connection'): CanvasObject {
  return { id, kind, from, to, x: 0, y: 0, w: 20, h: 20, ...(kind === 'arrow' && { points: [[0, 0], [20, 20]] }) }
}

function screen(player: Locator, id: string) {
  return player.locator(`[data-presentation-screen="${id}"]`)
}

function frame(player: Locator, id: string) {
  return screen(player, id).frameLocator('iframe')
}

function silentAudio() {
  const wav = Buffer.alloc(8044, 128)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(8000, 28)
  wav.writeUInt16LE(1, 32)
  wav.writeUInt16LE(8, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  return 'data:audio/wav;base64,' + wav.toString('base64')
}

test('plays a connected deck, fits authored viewports and preserves the canvas', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const [first, second, third, isolated] = await Promise.all([
      artifact(request, origin, 'first', 440, 0, '<button onclick="this.textContent = \'Changed\'">Run</button>' +
        `<audio loop src="${silentAudio()}"></audio><button onclick="document.querySelector('audio').play()">Play audio</button>`),
      artifact(request, origin, 'second', 880, 0, '<label>Name <input></label>'),
      artifact(request, origin, 'third', 440, 320, '<h1>Done</h1>'),
      artifact(request, origin, 'isolated', 0, 0, '<h1>Other flow</h1>'),
    ])
    const api = origin + '/api/boards/' + board.id
    const note: CanvasObject = { id: 'note', kind: 'note', x: 0, y: 320, w: 140, h: 80, text: 'Review' }
    expect((await request.post(api, { data: { version: board.version, put: [first, second, third, isolated, note,
      edge('first-second', first.id, second.id), edge('duplicate', first.id, second.id, 'arrow'),
      edge('second-third', second.id, third.id, 'arrow'), edge('partial', first.id, undefined, 'arrow'),
      edge('non-artifact', first.id, note.id),
    ] } })).ok()).toBe(true)
    const snapshot = async () => await (await request.get(api)).json() as Board
    await page.setViewportSize({ width: 1680, height: 900 })
    await page.goto(origin + '/boards/' + board.id)
    const card = page.locator('article[data-object="first"]')
    await card.getByRole('button', { name: 'Interact with preview' }).click()
    await card.frameLocator('iframe').getByRole('button', { name: 'Run' }).click()
    await card.getByRole('button', { name: 'Exit preview' }).click()
    await page.keyboard.press('Escape')
    await expect(card).not.toHaveAttribute('data-selected')
    const originalBounds = await card.boundingBox()
    const original = await snapshot()

    const present = page.getByRole('button', { name: 'Present' })
    await present.click()
    const player = page.getByRole('dialog', { name: 'Canvas presentation' })
    await expect(player).toBeVisible()
    await expect(player.locator('.presentation-picker-text strong')).toHaveCSS('font-size', '14px')
    await expect(player.locator('.presentation-picker-text > span')).toHaveCSS('font-size', '12px')
    await expect(screen(player, first.id)).toBeVisible()
    await expect(frame(player, first.id).getByRole('button', { name: 'Run' })).toBeVisible()
    expect(await frame(player, first.id).locator('body').evaluate(() => [innerWidth, innerHeight])).toEqual([360, 240])
    const fitted = (await screen(player, first.id).boundingBox())!
    expect(fitted.width / fitted.height).toBeCloseTo(1.5, 2)
    await expect(player.getByRole('status').filter({ hasText: 'Screen 1 of 3 in this route' })).toHaveCount(1)
    const reveal = player.getByRole('button', { name: 'Show presentation controls' })
    await page.keyboard.press('h')
    await expect(reveal).toBeFocused()
    await expect(player.getByRole('navigation', { name: 'Presentation controls' })).toHaveCount(0)
    await expect.poll(async () => (await screen(player, first.id).boundingBox())!.height).toBeGreaterThan(fitted.height)
    await page.keyboard.press('ArrowRight')
    await expect(screen(player, second.id)).toBeVisible()
    await page.keyboard.press('ArrowLeft')
    await expect(screen(player, first.id)).toBeVisible()
    await reveal.click()
    await expect(player.getByRole('button', { name: 'Presentation options' })).toBeFocused()
    await player.getByRole('button', { name: 'Fullscreen', exact: true }).click()
    await expect(reveal).toBeVisible()
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true)
    await frame(player, first.id).getByRole('button', { name: 'Run' }).focus()
    await page.keyboard.press('Escape')
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false)
    await expect(player).toBeVisible()
    await expect(player.getByRole('navigation', { name: 'Presentation controls' })).toBeVisible()
    const forward = player.getByRole('button', { name: 'Next', exact: true })
    const forwardX = (await forward.boundingBox())!.x
    await frame(player, first.id).getByRole('button', { name: 'Run' }).click()
    await frame(player, first.id).getByRole('button', { name: 'Play audio' }).click()
    const audio = frame(player, first.id).locator('audio')
    await expect.poll(() => audio.evaluate(element => (element as HTMLAudioElement).paused)).toBe(false)
    await player.getByRole('button', { name: 'Next' }).click()
    await expect.poll(async () => (await forward.boundingBox())!.x).toBeCloseTo(forwardX, 0)
    await expect.poll(() => audio.evaluate(element => (element as HTMLAudioElement).paused)).toBe(true)
    const input = frame(player, second.id).getByRole('textbox')
    await input.fill('Prototype')
    await input.press('ArrowLeft')
    await expect(screen(player, second.id)).toBeVisible()
    // A live snapshot refresh must not steal focus from authored controls.
    const updated = await request.post(api, { data: { version: original.version, put: [{ ...note, text: 'Remote edit' }] } })
    expect(updated.ok()).toBe(true)
    await expect(page.locator('[data-object="note"]')).toContainText('Remote edit')
    await expect(input).toBeFocused()
    await player.getByRole('button', { name: 'Back' }).click()
    await expect(frame(player, first.id).getByRole('button', { name: 'Changed' })).toBeVisible()
    expect(await audio.evaluate(element => (element as HTMLAudioElement).paused)).toBe(true)
    await page.keyboard.press('PageDown')
    await expect(input).toHaveValue('Prototype')
    await player.getByRole('button', { name: 'Next' }).click()
    await expect(player.getByRole('status').filter({ hasText: 'Screen 3 of 3 in this route' })).toContainText('End of flow')
    await expect(player.getByRole('button', { name: 'Next' })).toBeDisabled()
    const removed = await request.post(api, { data: { version: (await snapshot()).version, remove: [third.id, 'second-third'] } })
    expect(removed.ok()).toBe(true)
    await expect(screen(player, second.id)).toBeVisible()
    const restored = await request.post(api, { data: { version: (await snapshot()).version,
      put: [third, edge('second-third', second.id, third.id, 'arrow')] } })
    expect(restored.ok()).toBe(true)
    const choose = player.getByRole('button', { name: /^Choose screen/ })
    await choose.click()
    await expect(player.getByRole('menuitemradio', { name: 'third', exact: true })).toHaveCount(1)
    await expect(player.getByRole('menuitemradio', { name: 'second', exact: true })).toBeChecked()
    await page.keyboard.press('Escape')
    await expect(player.getByRole('menu')).toBeHidden()
    await expect(choose).toBeFocused()
    await expect(player).toBeVisible()
    await expect(screen(player, second.id)).toBeVisible()
    await player.getByRole('button', { name: 'Next' }).click()
    await choose.click()
    await player.getByRole('menuitemradio', { name: 'isolated', exact: true }).click()
    await expect(screen(player, isolated.id)).toBeVisible()
    await player.getByRole('button', { name: 'Back' }).click()
    await expect(screen(player, third.id)).toBeVisible()
    await player.getByRole('button', { name: 'Presentation options' }).click()
    await player.getByRole('menuitem', { name: 'Restart presentation' }).click()
    await expect(frame(player, first.id).getByRole('button', { name: 'Run' })).toBeVisible()

    const beforeExit = await snapshot()
    await player.getByRole('button', { name: 'Exit presentation' }).focus()
    await page.keyboard.press('Delete')
    await page.keyboard.press('Control+Z')
    await player.evaluate(node => {
      const data = new DataTransfer()
      data.setData('text/plain', 'Unwanted canvas paste')
      node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    })
    await page.keyboard.press('Escape')
    await expect(player).toBeHidden()
    await expect(present).toBeFocused()
    await expect(card.frameLocator('iframe').getByRole('button', { name: 'Changed' })).toBeVisible()
    expect(await card.boundingBox()).toEqual(originalBounds)
    expect((await snapshot()).version).toBe(beforeExit.version)

    const thirdCard = page.locator('article[data-object="third"]')
    await thirdCard.click({ position: { x: 60, y: 60 } })
    await expect(thirdCard).toHaveAttribute('data-selected', 'true')
    await present.click()
    await expect(screen(player, third.id)).toBeVisible()
    await expect(player.getByRole('button', { name: 'Back' })).toBeDisabled()
    await player.getByRole('button', { name: 'Exit presentation' }).click()
    await expect(thirdCard).toHaveAttribute('data-selected', 'true')
  })
})

test('follows authored links and explicit branch choices for a viewer, with cyclic Back history', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const [home, choice, done, other] = await Promise.all([
      artifact(request, origin, 'home', 0, 0, '<a href="#choice" data-scena-navigate="next">Continue</a> ' +
        '<button data-scena-navigate="other">Unconnected</button>'),
      artifact(request, origin, 'choice', 440, 0, '<button data-scena-navigate="home">Loop</button> ' +
        '<a href="#done" data-scena-navigate="id:next">Finish</a> <button data-scena-navigate="next">Ambiguous</button>'),
      artifact(request, origin, 'next', 880, 0, '<button onclick="document.querySelector(\'dialog\').showModal()">Open dialog</button>' +
        '<dialog><p>Native dialog</p></dialog><input aria-label="Volume" type="range" value="50">'),
      artifact(request, origin, 'other', 0, 330, '<h1>Disconnected</h1>'),
    ])
    const api = origin + '/api/boards/' + board.id
    expect((await request.post(api, { data: { version: board.version, put: [home, choice, done, other,
      edge('home-choice', home.id, choice.id), edge('choice-home', choice.id, home.id, 'arrow'), edge('choice-done', choice.id, done.id),
    ] } })).ok()).toBe(true)
    const seeded = await (await request.get(api)).json() as Board
    await page.route(api, route => route.request().method() === 'GET'
      ? route.fulfill({ json: { ...seeded, role: 'viewer' } }) : route.continue())
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(origin + '/boards/' + board.id)
    await expect(page.getByRole('button', { name: 'Shapes tools' })).toBeDisabled()
    await page.getByRole('button', { name: 'Present' }).click()
    const player = page.getByRole('dialog', { name: 'Canvas presentation' })
    await page.setViewportSize({ width: 320, height: 568 })
    const controls = player.getByRole('navigation', { name: 'Presentation controls' })
    await expect.poll(async () => {
      const bounds = await controls.boundingBox()
      return !!bounds && bounds.x >= 0 && bounds.x + bounds.width <= 320
    }).toBe(true)
    expect(await controls.getByRole('button').evaluateAll(buttons => buttons.every(button => {
      const bounds = button.getBoundingClientRect()
      return bounds.width >= 44 && bounds.height >= 44
    }))).toBe(true)
    await page.setViewportSize({ width: 390, height: 844 })
    await frame(player, home.id).getByRole('button', { name: 'Unconnected' }).click()
    await expect(screen(player, home.id)).toBeVisible()
    const next = frame(player, home.id).getByRole('link', { name: 'Continue' })
    await next.evaluate((element: HTMLAnchorElement) => element.click())
    await expect(screen(player, home.id)).toBeVisible()
    await next.click()
    await expect(screen(player, choice.id)).toBeVisible()
    const branch = player.getByRole('button', { name: 'Next', exact: true })
    await branch.focus()
    await page.keyboard.press('ArrowRight')
    await expect(player.getByRole('menuitem')).toHaveCount(2)
    await page.keyboard.press('ArrowDown')
    await expect(screen(player, choice.id)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(player.getByRole('menu')).toBeHidden()
    await expect(branch).toBeFocused()
    await expect(player).toBeVisible()
    await frame(player, choice.id).getByRole('button', { name: 'Ambiguous' }).click()
    await expect(screen(player, choice.id)).toBeVisible()
    await frame(player, choice.id).getByRole('button', { name: 'Loop' }).click()
    await expect(screen(player, home.id)).toBeVisible()
    await player.getByRole('button', { name: 'Back' }).click()
    await expect(screen(player, choice.id)).toBeVisible()
    await branch.click()
    await player.getByRole('menuitem', { name: 'next', exact: true }).click()
    await expect(screen(player, done.id)).toBeVisible()
    const slider = frame(player, done.id).getByRole('slider')
    await slider.focus()
    await slider.press('ArrowRight')
    await expect(slider).toHaveValue('51')
    await frame(player, done.id).getByRole('button', { name: 'Open dialog' }).click()
    await expect(frame(player, done.id).getByText('Native dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(frame(player, done.id).getByText('Native dialog')).toBeHidden()
    await expect(player).toBeVisible()
    await player.getByRole('button', { name: 'Back' }).click()
    await frame(player, choice.id).getByRole('link', { name: 'Finish' }).click()
    await expect(screen(player, done.id)).toBeVisible()
    await slider.focus()
    await slider.press('Escape')
    await expect(player).toBeHidden()
    expect((await (await request.get(api)).json() as Board).version).toBe(seeded.version)
  })
})
