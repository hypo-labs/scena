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

export async function withBoard(request: APIRequestContext, run: (origin: string, initial: Board) => Promise<void>) {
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
    '--public-url', origin, '--preview-origin', 'http://localhost:' + port])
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
