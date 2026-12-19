import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import type { Board } from '../src/canvas/model'
import { withBoard } from './canvas-fixture'

test('inserts an editable Mermaid diagram and round-trips exported PNG', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const boardUrl = origin + '/api/boards/' + initial.id
    const current = async () => (await (await request.get(boardUrl)).json()) as Board
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(origin + '/boards/' + initial.id)
    await expect(page.getByRole('navigation', { name: 'Canvas tools' })).toBeVisible()
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Mermaid diagram', exact: true }).click()
    const mermaid = page.getByRole('dialog', { name: 'Mermaid diagram' })
    await mermaid.getByRole('textbox', { name: 'Mermaid source' }).fill('flowchart LR\n A[Design] --> B{Approved?}\n B -->|Yes| C[Build]')
    await mermaid.getByRole('button', { name: 'Preview', exact: true }).click()
    await expect(mermaid.getByText(/editable elements/)).toBeVisible({ timeout: 20000 })
    await mermaid.getByRole('button', { name: 'Insert diagram' }).click()
    await expect.poll(async () => (await current()).objects.some(item => item.text === 'Design')).toBe(true)
    const before = await current()
    expect(before.objects.some(item => item.kind === 'arrow' && item.from && item.to)).toBe(true)
    await page.getByRole('navigation', { name: 'Canvas tools' }).getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Export drawing', exact: true }).click()
    const exportDialog = page.getByRole('dialog', { name: 'Export drawing' })
    await exportDialog.getByLabel('Format').selectOption('png')
    await exportDialog.getByLabel('Embed editable drawing data').check()
    const downloaded = page.waitForEvent('download')
    await exportDialog.getByRole('button', { name: 'Download', exact: true }).click()
    const file = await downloaded
    expect(file.suggestedFilename()).toMatch(/\.png$/)
    expect((await readFile((await file.path())!)).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    await exportDialog.getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByRole('navigation', { name: 'Canvas tools' }).getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Import drawing', exact: true }).click()
    const importer = page.getByRole('dialog', { name: 'Import drawing' })
    await importer.locator('input[type=file]').setInputFiles({ name: 'scene.png', mimeType: 'image/png', buffer: await readFile((await file.path())!) })
    await expect(importer.getByText(/elements ready to import/)).toBeVisible()
    await importer.getByRole('button', { name: 'Insert drawing' }).click()
    await expect.poll(async () => (await current()).objects.length).toBe(before.objects.length * 2)
  })
})

test('edits independent stroke and fill, creates a library item, and inserts a chart', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const boardUrl = origin + '/api/boards/' + initial.id
    const current = async () => (await (await request.get(boardUrl)).json()) as Board
    await request.post(boardUrl, { data: { version: initial.version, put: [{ id: 'shape', kind: 'rect', x: 0, y: 0, w: 300, h: 160, text: 'Review' }] } })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(origin + '/boards/' + initial.id)
    const shape = page.locator('[data-kind="rect"][data-object="shape"]').first()
    await shape.click({ position: { x: 20, y: 20 } })
    await page.getByRole('group', { name: 'Selection tools' }).getByRole('button', { name: 'Style', exact: true }).click()
    const inspector = page.getByRole('region', { name: 'Selection inspector' })
    await inspector.getByRole('button', { name: 'Background #e03131' }).click()
    await inspector.getByLabel('Fill pattern').selectOption('hachure')
    await inspector.getByLabel('Sloppiness').selectOption('2')
    await expect.poll(async () => (await current()).objects[0]?.style).toMatchObject({ background: '#e03131', fill: 'hachure', roughness: 2 })
    await inspector.getByRole('button', { name: 'Close inspector' }).click()
    await page.getByRole('navigation', { name: 'Canvas tools' }).getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Drawing library', exact: true }).click()
    const library = page.getByRole('dialog', { name: 'Drawing library' })
    await library.getByLabel('Item name').fill('Review node')
    await library.getByRole('button', { name: 'Add selection' }).click()
    await library.getByRole('button', { name: /^Review node [0-9]+ elements$/ }).click()
    await expect.poll(async () => (await current()).objects.length).toBe(2)
    await page.getByRole('navigation', { name: 'Canvas tools' }).getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Data chart', exact: true }).click()
    const chart = page.getByRole('dialog', { name: 'Data chart' })
    await chart.getByLabel('Chart style').selectOption('line')
    await chart.getByRole('button', { name: 'Preview' }).click()
    await expect(chart.getByText(/editable elements/)).toBeVisible()
    await chart.getByRole('button', { name: 'Insert chart' }).click()
    await expect.poll(async () => (await current()).objects.some(item => item.text === 'Actual')).toBe(true)
  })
})
