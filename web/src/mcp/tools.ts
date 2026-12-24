import { App } from '@modelcontextprotocol/ext-apps'
import { isRecord } from '../preview/preview-protocol'

export { isRecord }
export type Data = Record<string, unknown>
export type Call = (name: string, args: Data) => Promise<Data>
export const app = new App({ name: 'Scena', version: '1.0.0' }, {}, { webMcpBridge: false })

export function str(value: unknown) {
  return typeof value === 'string' ? value : ''
}

export function rows(value: unknown): Data[] {
  if (!Array.isArray(value) || !value.every(isRecord)) throw new Error('Invalid Scena list.')
  return value
}

export function failure(error: unknown) {
  return error instanceof Error ? error.message : 'Scena could not complete this request.'
}

export function resultData(result: Awaited<ReturnType<App['callServerTool']>>): Data {
  const data = result.structuredContent
  if (result.isError) {
    throw new Error((isRecord(data) && str(data.error)) || result.content.find(block => block.type === 'text')?.text || 'Request failed.')
  }
  if (!isRecord(data)) throw new Error('Missing Scena data.')
  const preview = result._meta?.scenaPreview
  return typeof preview === 'string' && preview.length <= 384 * 1024 ? { ...data, preview } : data
}

export const call: Call = async (name, args) => resultData(await app.callServerTool({ name, arguments: args }))

export function nextOffset(value: unknown, offset = 0) {
  if (value == null) return null
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= offset) {
    throw new Error('Invalid Scena page offset.')
  }
  return value
}

// read_html offsets count Unicode code points. Never infer them from JS string length.
export async function readHtml(review_id: string, revision: string, signal: AbortSignal) {
  const limit = 32000
  let offset = 0
  let html = ''
  for (let page = 0; page < 32; page++) {
    const result = await app.callServerTool({
      name: 'read_html', arguments: { review_id, revision, offset, limit },
    }, { signal })
    signal.throwIfAborted()
    const data = resultData(result)
    if (data.review_id !== review_id || data.revision !== revision || typeof data.html !== 'string') {
      throw new Error('The preview does not match this revision.')
    }
    const size = Array.from(data.html).length
    const next = nextOffset(data.next_offset, offset)
    if (size > limit || (next !== null && next !== offset + size)) throw new Error('Incomplete preview.')
    html += data.html
    if (next === null) return html
    offset = next
  }
  throw new Error('This preview is too large. Open the review in Scena.')
}
