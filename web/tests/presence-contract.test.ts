import { expect, test } from 'vitest'
import contract from '../../tests/fixtures/presence-contract.json'
import { validPresence } from '../src/canvas/model'

test('the canvas accepts paired presenter and remote updates after Rust strips the private key', () => {
  expect(validPresence(contract.presenter)).toBe(true)
  expect(validPresence(contract.remote)).toBe(true)
  for (const invalid of contract.invalid) expect(validPresence(invalid), JSON.stringify(invalid)).toBe(false)
})
