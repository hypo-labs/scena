import { expect, test } from '@playwright/test'
import type { Locator } from '@playwright/test'
import type { Board, CanvasObject } from '../src/canvas/model'
import { withBoard } from './canvas-fixture'

async function paste(target: Locator, formats: Record<string, string>) {
  await target.evaluate((node, formats) => {
    const data = new DataTransfer()
    for (const [type, value] of Object.entries(formats)) data.setData(type, value)
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, formats)
}

test('copies and cuts a frame without copying or removing its discussion', async ({ page, context, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    const frame: CanvasObject = { id: 'frame', kind: 'frame', text: 'Layout', x: 0, y: 0, w: 390, h: 280 }
    const left: CanvasObject = { id: 'left', kind: 'rect', x: 25, y: 40, w: 85, h: 70, group: 'pair', frame: frame.id }
    const right: CanvasObject = { ...left, id: 'right', kind: 'ellipse', x: 195 }
    const edge: CanvasObject = { id: 'edge', kind: 'connection', x: 0, y: 0, w: 0, h: 0, from: left.id, to: right.id }
    const discussion: CanvasObject = { id: 'discussion', kind: 'thread', x: 15, y: 20, w: 0, h: 0,
      anchor: left.id, messages: [{ name: 'Reviewer', text: 'Keep this conversation' }] }
    expect((await request.post(api, { data: { version: initial.version, put: [frame, left, right, edge, discussion] } })).ok()).toBe(true)
    const snapshot = async () => (await (await request.get(api)).json() as Board).objects

    await context.grantPermissions(['clipboard-read'], { origin })
    await page.goto(origin + '/boards/' + initial.id)
    await page.getByRole('button', { name: 'Rename frame Layout' }).click()
    await page.keyboard.press('ControlOrMeta+C')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('')
    await page.mouse.move(880, 530)
    await page.keyboard.press('ControlOrMeta+V')
    await expect.poll(async () => (await snapshot()).length).toBe(9)
    const first = await snapshot()
    const copied = first.find(item => item.kind === 'frame' && item.id !== frame.id)!
    const members = first.filter(item => item.frame === copied.id)
    const newLeft = members.find(item => item.kind === left.kind)!
    const newRight = members.find(item => item.kind === right.kind)!
    expect(newLeft).toMatchObject({ x: left.x, y: left.y })
    expect(newLeft.group).toBeTruthy()
    expect(newLeft.group).not.toBe(left.group)
    expect(newRight.group).toBe(newLeft.group)
    expect(first).toContainEqual(expect.objectContaining({ kind: 'connection', from: newLeft.id, to: newRight.id }))
    expect(first.filter(item => item.kind === 'thread')).toEqual([expect.objectContaining(discussion)])
    const pastedFrame = page.locator(`[data-object="${copied.id}"][data-selected]`)
    await expect(pastedFrame).toBeVisible()
    const area = (await pastedFrame.boundingBox())!
    expect(area.x + area.width / 2).toBeCloseTo(880, 0)
    expect(area.y + area.height / 2).toBeCloseTo(530, 0)

    await page.keyboard.press('ControlOrMeta+Z')
    await expect.poll(async () => (await snapshot()).length).toBe(5)
    await page.getByRole('button', { name: 'Rename frame Layout' }).click()
    await page.keyboard.press('ControlOrMeta+X')
    await expect.poll(async () => (await snapshot()).map(item => item.id)).toEqual([discussion.id])
    expect((await snapshot())[0]).toMatchObject({ x: left.x + discussion.x, y: left.y + discussion.y, messages: discussion.messages })
    expect((await snapshot())[0]?.anchor).toBeUndefined()

    await page.keyboard.press('ControlOrMeta+V')
    await expect.poll(async () => (await snapshot()).length).toBe(5)
    await page.keyboard.press('ControlOrMeta+Z')
    await expect.poll(async () => (await snapshot()).length).toBe(1)
    await page.keyboard.press('ControlOrMeta+Z')
    await expect.poll(async () => (await snapshot()).find(item => item.id === discussion.id)?.anchor).toBe(left.id)
  })
})

test('pastes annotations independently and treats outside clipboard data as text', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    const shape: CanvasObject = { id: 'shape', kind: 'rect', x: 460, y: 340, w: 160, h: 125 }
    const note: CanvasObject = { id: 'note', kind: 'note', x: 30, y: 15, w: 95, h: 70, anchor: shape.id, text: 'Private note' }
    expect((await request.post(api, { data: { version: initial.version, put: [shape, note] } })).ok()).toBe(true)
    const snapshot = async () => (await (await request.get(api)).json() as Board).objects
    await page.goto(origin + '/boards/' + initial.id)
    const stage = page.getByRole('main', { name: 'Canvas workspace' })
    const original = page.locator('[data-object="note"]')
    await original.click()
    await page.keyboard.press('ControlOrMeta+C')
    await page.mouse.move(880, 500)
    await paste(stage, {})
    await expect.poll(async () => (await snapshot()).length).toBe(3)
    const standalone = (await snapshot()).find(item => item.kind === 'note' && item.id !== note.id)!
    expect(standalone).toMatchObject({ w: note.w, h: note.h, text: note.text })
    expect(standalone.anchor).toBeUndefined()
    await expect(page.locator(`[data-object="${standalone.id}"][data-selected]`)).toBeVisible()

    await paste(stage, { 'application/x-scena-canvas': JSON.stringify({ board: initial.id, items: [shape] }) })
    expect((await snapshot()).length).toBe(3)
    await paste(stage, { 'text/plain': 'Pasted from outside\nSecond line', 'text/html': '<b>Ignored HTML</b>' })
    await expect.poll(async () => (await snapshot()).find(item => item.kind === 'text')?.text).toBe('Pasted from outside\nSecond line')

    await original.dblclick()
    const editor = page.getByRole('textbox', { name: 'Edit sticky note' })
    await expect(editor).toBeFocused()
    await paste(editor, { 'text/plain': 'Stay in editor' })
    expect((await snapshot()).length).toBe(4)

    const second = await request.post(origin + '/api/boards', { data: { title: 'Other canvas' } })
    expect(second.ok()).toBe(true)
    const { id: secondId } = await second.json() as { id: string }
    await page.goto(origin + '/boards/' + secondId)
    await stage.focus()
    await page.keyboard.press('ControlOrMeta+V')
    await expect(stage.locator('[data-object]')).toHaveCount(0)
  })
})
