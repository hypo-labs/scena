import { expect, test } from 'vitest'
import { shakeDetector } from '../src/review/mobile-controls'

test('a shake requires two strong opposing changes on the same axis', () => {
  const detect = shakeDetector()
  expect(detect(0, [0, 0, 10])).toBe(false)
  expect(detect(80, [15, 0, 10])).toBe(false)
  expect(detect(160, [15, 12, 10])).toBe(false)
  expect(detect(240, [15, -5, 10])).toBe(true)
})

test('ignores noise, repeated samples and distant peaks', () => {
  const detect = shakeDetector()
  expect(detect(0, [0, 0, 10])).toBe(false)
  expect(detect(20, [12, 3, 9])).toBe(false)
  expect(detect(80, [2, 2, 9])).toBe(false)
  expect(detect(160, [0, 0, 9])).toBe(false)
  expect(detect(240, [12, 0, 9])).toBe(false)
  expect(detect(950, [-12, 0, 9])).toBe(false)
})
