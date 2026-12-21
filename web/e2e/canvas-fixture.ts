import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import type { Board } from '../src/canvas/model'

const binary = fileURLToPath(new URL('../../target/debug/scena', import.meta.url))

export async function withBoard(request: APIRequestContext, run: (origin: string, initial: Board) => Promise<void>, brandFile?: string) {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const address = socket.address()
  socket.close()
  await once(socket, 'close')
  if (!address || typeof address === 'string') throw Error('Missing test port')
  const port = address.port
  const origin = 'http://127.0.0.1:' + port
  const data = mkdtempSync(join(tmpdir(), 'scena-canvas-'))
  const server = spawn(binary, ['serve', '--listen', '127.0.0.1:' + port, '--data-dir', data,
    '--public-url', origin, '--preview-origin', 'http://localhost:' + port],
    { env: { ...process.env, ...(brandFile && { SCENA_BRAND_FILE: brandFile }) } })
  const exited = once(server, 'exit')
  try {
    await expect.poll(async () => request.get(origin + '/healthz').then(response => response.ok(), () => false)).toBe(true)
    const created = await request.post(origin + '/api/boards', { data: { title: 'Canvas QA' } })
    expect(created.ok()).toBe(true)
    const { id } = await created.json() as { id: string }
    const current = await request.get(origin + '/api/boards/' + id)
    expect(current.ok()).toBe(true)
    await run(origin, await current.json() as Board)
  } finally {
    server.kill()
    await exited
    rmSync(data, { recursive: true, force: true })
  }
}

export async function chooseTool(page: import('@playwright/test').Page, label: string) {
  const dock = page.getByRole('navigation', { name: 'Canvas tools' })
  await expect(dock).toBeVisible()
  const families: Record<string, string> = {
    Freehand: 'Draw tools', Eraser: 'Draw tools', 'Laser pointer': 'Draw tools', 'Bucket fill': 'Draw tools', 'Draw to shape': 'Draw tools', Rectangle: 'Shapes tools', Ellipse: 'Shapes tools',
    Diamond: 'Shapes tools', Frame: 'Shapes tools', Arrow: 'Connectors tools', Line: 'Connectors tools',
    'Connect objects': 'Connectors tools', Text: 'Text tools', 'Sticky note': 'Text tools', Pan: 'More tools',
  }
  const family = families[label]
  const direct = dock.getByRole('button', { name: label, exact: true })
  if (await direct.isVisible()) return direct.click()
  const trigger = dock.getByRole('button', { name: family, exact: true })
  await (await trigger.isVisible() ? trigger : dock.getByRole('button', { name: 'Insert', exact: true })).click()
  await page.getByRole('button', { name: label, exact: true }).click()
}

export async function openMore(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'More tools', exact: true }).click()
  return page.getByRole('dialog', { name: 'More tools', exact: true })
}

export async function chooseThreads(page: import('@playwright/test').Page) {
  const direct = page.getByRole('button', { name: 'Threads', exact: true })
  if (!(await direct.isVisible())) await openMore(page)
  await direct.click()
}
