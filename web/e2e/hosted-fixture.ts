import { scenaEnv } from './environment'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'

const binary = fileURLToPath(new URL('../../target/debug/scena', import.meta.url))

export async function withHosted(request: APIRequestContext, run: (origin: string, preview: string) => Promise<void>, themeFile?: string, brandFile?: string) {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const address = socket.address()
  socket.close()
  await once(socket, 'close')
  if (!address || typeof address === 'string') throw Error('Missing test port')

  const listen = '127.0.0.1:' + address.port
  const origin = 'http://' + listen
  const preview = 'http://localhost:' + address.port
  const data = mkdtempSync(join(tmpdir(), 'scena-hosted-e2e-'))
  const server = spawn(binary, ['serve', '--listen', listen, '--data-dir', data,
    '--public-url', origin, '--preview-origin', preview], { env: {
      ...scenaEnv,
      SCENA_THEME_FILE: themeFile,
      SCENA_BRAND_FILE: brandFile,
    }, stdio: ['ignore', 'ignore', 'pipe'] })
  let spawnError: Error | undefined
  let stderr = ''
  server.once('error', error => { spawnError = error })
  server.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4096) })
  const closed = new Promise<void>(resolve => { server.once('close', () => resolve()) })
  try {
    await expect.poll(async () => {
      if (spawnError) throw spawnError
      if (server.exitCode !== null || server.signalCode !== null) {
        await closed
        throw Error(`Scena stopped before becoming ready (${server.exitCode ?? server.signalCode}): ${stderr.trim()}`)
      }
      return request.get(origin + '/healthz', { timeout: 1000 }).then(response => response.ok(), () => false)
    }, { intervals: [25, 50, 100, 250], message: 'Scena hosted fixture becomes ready' }).toBe(true)
    await run(origin, preview)
  } finally {
    server.kill()
    const forceStop = setTimeout(() => server.kill('SIGKILL'), 1000)
    await closed
    clearTimeout(forceStop)
    rmSync(data, { recursive: true, force: true })
  }
}
