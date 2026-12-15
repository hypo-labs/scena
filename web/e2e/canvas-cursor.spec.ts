import { expect, test } from '@playwright/test'
import { withBoard } from './canvas-fixture'

test('agent cursor glides to the target and respects reduced motion', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const move = async (x: number) => {
      const response = await request.post(origin + '/api/boards/' + board.id + '/presence', {
        data: { session: 'guide', name: 'Guide', agent: true, x, y: 0 },
      })
      expect(response.ok()).toBeTruthy()
    }
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    await move(0)
    await page.goto(origin + '/boards/' + board.id)
    const cursor = page.locator('.canvas-cursor')
    await expect(cursor).toHaveText('Guide')
    await cursor.evaluate(element => {
      const samples = new Set<string>()
      new MutationObserver(() => {
        samples.add(element.style.left)
        element.dataset.samples = String(samples.size)
      }).observe(element, { attributes: true, attributeFilter: ['style'] })
    })
    const left = () => cursor.evaluate(el => parseFloat(el.style.left))
    const start = await left()
    await move(400)
    await expect.poll(left).toBeCloseTo(start + 400)
    expect(Number(await cursor.getAttribute('data-samples'))).toBeGreaterThan(2)
    const before = Number(await cursor.getAttribute('data-samples'))
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await move(0)
    await expect.poll(left).toBeCloseTo(start)
    expect(Number(await cursor.getAttribute('data-samples'))).toBe(before + 1)
  })
})
