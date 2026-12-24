import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const compileDir = mkdtempSync(join(tmpdir(), 'scena-bridge-'))
const tsc = fileURLToPath(new URL('../web/node_modules/typescript/bin/tsc', import.meta.url))
const protocol = fileURLToPath(new URL('../web/src/preview/preview-protocol.ts', import.meta.url))
let previewMessage
try {
  // Run the same validator on every Node version supported by the web package.
  execFileSync(process.execPath, [tsc, '--ignoreConfig', '--target', 'ES2022', '--module', 'ESNext',
    '--strict', '--noUncheckedIndexedAccess', '--outDir', compileDir, protocol], { stdio: 'inherit' })
  const modulePath = join(compileDir, 'preview-protocol.mjs')
  renameSync(join(compileDir, 'preview-protocol.js'), modulePath)
  const validator = await import(pathToFileURL(modulePath))
  previewMessage = validator.previewMessage
} finally {
  rmSync(compileDir, { recursive: true, force: true })
}

const frame = {}
const ready = { type: 'ready', generation: 'current', document: 'loaded' }
const request = '3687bc2a-3073-4c03-886e-e927bdd7446f'
function receive(message, overrides = {}) {
  return previewMessage({ source: frame, origin: 'null', data: JSON.stringify(message), ...overrides },
    frame, ready.generation, ready.document)
}
assert.deepEqual(receive(ready), ready)
for (const override of [{ source: {} }, { origin: 'https://example.org' }, { data: {} },
  { data: ' '.repeat(201) + JSON.stringify(ready) }, { data: '{' }]) {
  assert.equal(receive(ready, override), null)
}
for (const fields of [{ generation: 'past' }, { document: 'previous' }, { type: 'submit' }, { extra: true }]) {
  assert.equal(receive({ ...ready, ...fields }), null)
}
const blocked = { ...ready, type: 'blocked', resource: 'controls.json' }
assert.deepEqual(receive(blocked), blocked)
for (const resource of ['', 'x'.repeat(181), 42]) assert.equal(receive({ ...blocked, resource }), null)
const navigate = { ...ready, type: 'navigate', destination: 'id:next' }
assert.deepEqual(receive(navigate), navigate)
for (const destination of ['next', 'screen_1', 'a'.repeat(128)]) assert.deepEqual(receive({ ...navigate, destination }), { ...navigate, destination })
for (const destination of ['', 'https://example.org', 'id:', 'id:id:next', 'a'.repeat(129), 42]) assert.equal(receive({ ...navigate, destination }), null)
assert.equal(receive({ ...navigate, document: 'superseded' }), null)
assert.equal(receive({ ...navigate, extra: true }), null)
const target = { anchor: 'cutover', label: '2. Cut over', quote: '2. Cut over', before: '', after: '', truncated: false }
const pick = { ...ready, type: 'pick', target }
assert.deepEqual(receive(pick), pick)
for (const change of [{ after: 'x'.repeat(257) }, { truncated: 'false' }, { value: 'hidden' }, { anchor: '' }]) {
  assert.equal(receive({ ...pick, target: { ...target, ...change } }), null)
}
assert.equal(receive({ ...pick, document: 'superseded' }), null)
const observation = { ...ready, type: 'observation', request: 'requested', status: 'hidden' }
assert.deepEqual(receive(observation), observation)
for (const change of [{ document: 'previous' }, { request: null }, { status: 'resolve' }, { extra: 1 }]) {
  assert.equal(receive({ ...observation, ...change }), null)
}
const highlight = { ...ready, type: 'highlight', box: [0, -5, 100, 20], hint: 'cutover' }
assert.deepEqual(receive(highlight), highlight)
const moving = { ...highlight, animate: true }
assert.deepEqual(receive(moving), moving)
for (const change of [{ animate: false }, { animate: 'true' }, { hint: '' }, { box: null }, { boxes: [] }]) {
  assert.equal(receive({ ...moving, ...change }), null)
}
for (const change of [{ document: 'previous' }, { box: [0, 0, -1, 2] }, { box: [0, 0, '100%', 20] },
  { box: [0, 0, 1e9, 20] }, { box: [0] }, { hint: 'x'.repeat(49) }]) {
  assert.equal(receive({ ...highlight, ...change }), null)
}

const { anchor, ...context } = target
const element = { ...context, kind: 'element', tag: 'button', path: [1, 2, 1] }
const range = { ...element, kind: 'range', tag: 'p', quote: '🍋'.repeat(2000) }
const structured = { ...element, incomplete: true, structure: '0123456789abcdef' }
assert.deepEqual(receive({ ...pick, target: structured })?.target, structured)
for (const fields of [{ kind: 'range' }, { structure: null }, { structure: '0123456789abcdeg' }, { structure: 'abc' }])
  assert.equal(receive({ ...pick, target: { ...structured, ...fields } }), null)
assert.equal(receive({ ...pick, target: { ...element, structure: structured.structure } }), null)
for (const candidate of [element, range]) {
  const message = { ...pick, target: candidate }
  assert.deepEqual(receive(message), message)
  assert.equal(receive(message, { source: {} }), null)
  assert.equal(receive({ ...message, generation: 'old' }), null)
  for (const fields of [{ path: [] }, { path: Array(33).fill(1) }, { path: [1.5] },
    { path: [65536] }, { path: [0] }, { anchor }, { incomplete: null },
    { tag: '<p>' }, { quote: '🍋'.repeat(2001) }, { token: 'extra' }]) {
    assert.equal(receive({ ...message, target: { ...candidate, ...fields } }), null)
  }
}
const selection = { ...ready, type: 'selection', selection: { id: 7, boxes: [[0, 0, 8, 12]], input: 'pointer' } }
assert.deepEqual(receive(selection), selection)
const touchSelection = { ...selection, selection: { ...selection.selection, input: 'touch' } }
assert.deepEqual(receive(touchSelection), touchSelection)
assert.deepEqual(receive({ ...selection, selection: null }), { ...selection, selection: null })
assert.equal(receive({ ...selection, target: range }), null)
for (const change of [{ id: 0 }, { id: '7' }, { id: 1.5 }, { input: 'invalid' }, { boxes: [[0, -5, 8, 12]] },
  { boxes: [[0, 0, 0, 12]] }, { boxes: Array(65).fill([0, 0, 8, 12]) }, { quote: 'hidden' }]) {
  assert.equal(receive({ ...selection, selection: { ...selection.selection, ...change } }), null)
}
const captured = { ...ready, type: 'selection-captured', request, target: range }
assert.deepEqual(receive(captured), captured)
assert.deepEqual(receive({ ...captured, target: null }), { ...captured, target: null })
assert.equal(receive({ ...captured, request: 'invalid' }), null)
assert.equal(receive({ ...captured, document: 'previous' }), null)
const enclosed = { ...captured, target: { ...range, context: { before: 'Heading', after: '' } } }
assert.deepEqual(receive(enclosed), enclosed)
for (const context of [null, { before: '', after: '' }, { before: 'x'.repeat(257), after: '' },
  { before: 'Heading', after: '', value: 'hidden' }]) {
  assert.equal(receive({ ...captured, target: { ...range, context } }), null)
}
assert.equal(receive({ ...pick, target: { ...element, context: enclosed.target.context } }), null)
assert.equal(receive({ ...captured, target: element }), null)
assert.equal(receive({ ...captured, target: { ...range, quote: '  ' } }), null)
const draftOutline = { ...ready, type: 'draft-outline', request, boxes: [[0, 0, 8, 12]] }
assert.deepEqual(receive(draftOutline), draftOutline)
for (const change of [{ request: 'invalid' }, { document: 'previous' }, { boxes: [[0, -5, 8, 12]] },
  { boxes: Array(65).fill([0, 0, 8, 12]) }, { target: range }]) {
  assert.equal(receive({ ...draftOutline, ...change }), null)
}
const fragments = { ...ready, type: 'highlight', boxes: [[0, 0, 32, 12], [0, 12, 16, 12]], hint: '' }
assert.deepEqual(receive(fragments), fragments)
assert.equal(receive({ ...fragments, animate: true }), null)
assert.equal(receive({ ...fragments, boxes: Array(65).fill([0, 0, 1, 1]) }), null)
assert.equal(receive({ ...fragments, boxes: [[0, 0, -1, 1]] }), null)

const dirty = { ...ready, type: 'geometry-dirty' }
assert.deepEqual(receive(dirty), dirty)
assert.equal(receive({ ...dirty, targets: [] }), null)
const geometry = {
  ...ready,
  type: 'geometry',
  request,
  results: [{ status: 'attached', box: [8, 10, 20, 30] }, { status: 'hidden', box: null }],
}
const applied = { ...ready, type: 'mode-applied', request: geometry.request }
assert.deepEqual(receive(applied), applied)
assert.equal(receive({ ...applied, request: 'invalid' }), null)
assert.equal(receive({ ...applied, document: 'previous' }), null)
assert.deepEqual(receive(geometry), geometry)
const approximate = { ...geometry, results: [{ status: 'ambiguous', box: [8, 10, 1, 1] }] }
assert.deepEqual(receive(approximate), approximate)
for (const change of [
  { request: 'invalid' }, { document: 'superseded' }, { generation: 'old' }, { results: [] },
  { results: Array(5).fill(geometry.results[0]) },
  { results: [{ status: 'removed', box: [0, 0, 20, 10] }] },
  { results: [{ status: 'attached', box: [0, -5, 20, 10] }] },
  { results: [{ status: 'attached', box: [0, 0, 0, 10] }] },
  { results: [{ status: 'attached', box: null, authority: 'extra' }] },
]) assert.equal(receive({ ...geometry, ...change }), null)
for (const override of [{ source: {} }, { origin: 'https://example.org' }])
  assert.equal(receive(geometry, override), null)
