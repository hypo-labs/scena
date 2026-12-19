import { requestId } from '../request-id'
import { MAX_BOARD_OBJECTS } from './model'
import type { CanvasObject, Point } from './model'

export type ChartType = 'bar' | 'line' | 'radar'
export type ChartData = { labels: string[], series: { name: string, values: number[] }[] }
const colors = ['#ae421e', '#1971c2', '#2b8a3e', '#862e9c', '#e67700', '#0b7285', '#5c940d']

function splitRows(source: string, delimiter: string) {
  const rows: string[][] = []
  let row: string[] = [], cell = '', quoted = false
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (char === '"') {
      if (quoted && source[i + 1] === '"') { cell += '"'; i++ }
      else if (quoted || !cell) quoted = !quoted
      else cell += char
    } else if (!quoted && char === delimiter) { row.push(cell.trim()); cell = '' }
    else if (!quoted && (char === '\n' || char === '\r')) {
      if (char === '\r' && source[i + 1] === '\n') i++
      row.push(cell.trim()); rows.push(row); row = []; cell = ''
    } else cell += char
  }
  if (quoted) throw Error('A quoted cell is incomplete.')
  row.push(cell.trim())
  if (row.some(Boolean)) rows.push(row)
  return rows.filter(row => row.some(Boolean))
}
function numeric(cell: string) {
  const negative = /^\(.*\)$/.test(cell)
  const percent = /%$/.test(cell)
  const raw = cell.replace(/[()\p{Sc}\s%]/gu, '')
  // Decimal commas are common in spreadsheets copied as tab-separated cells.
  const normalized = /^[-+]?\d+,\d{1,2}$/.test(raw) ? raw.replace(',', '.') : raw.replaceAll(',', '')
  if (!/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(normalized)) return undefined
  const value = Number(normalized) * (negative ? -1 : 1) / (percent ? 100 : 1)
  return Number.isFinite(value) ? value : undefined
}

export function parseChart(source: string, transpose = false): ChartData {
  const clean = source.trim()
  if (!clean || clean.length > 50_000) throw Error('Enter up to 50,000 characters of spreadsheet data.')
  const options = ['\t', ';', ','].map(delimiter => splitRows(clean, delimiter))
  let rows = options.sort((a, b) => (b[0]?.length ?? 0) - (a[0]?.length ?? 0)).find(option => option.length > 1 && option.every(row => row.length === option[0]?.length))
  if (!rows || rows[0]!.length < 2) throw Error('Use rows of equal length separated by tabs, commas or semicolons.')
  if (transpose) rows = rows[0]!.map((_, i) => rows!.map(row => row[i]!))
  const first = rows[0]!
  const hasHeader = first.slice(1).some(cell => numeric(cell) === undefined)
  const data = hasHeader ? rows.slice(1) : rows
  if (!data.length) throw Error('Enter at least one numeric data row.')
  const labels = data.map((row, i) => row[0] || String(i + 1))
  if (labels.length > 50 || first.length > 9) throw Error('A chart supports up to 50 rows and eight series.')
  const series = first.slice(1).map((name, index) => ({ name: hasHeader ? name || `Series ${index + 1}` : `Series ${index + 1}`,
    values: data.map(row => {
      const value = numeric(row[index + 1]!)
      if (value === undefined) throw Error('All data values must be numbers.')
      return value
    }) }))
  return { labels, series }
}

// Charts are ordinary grouped drawing objects. Once inserted, each axis,
// label, bar, and point can be styled, moved, copied, and edited independently.
export function chartObjects(data: ChartData, type: ChartType, at: Point): CanvasObject[] {
  const group = requestId()
  const output: CanvasObject[] = []
  const w = Math.max(420, data.labels.length * (type === 'bar' ? 44 * data.series.length : 45)), h = 300
  const x = at.x - w / 2, y = at.y - h / 2
  function add(item: Omit<CanvasObject, 'id' | 'group'>) { output.push({ ...item, group, id: requestId() }) }
  function label(value: string, left: number, top: number, width: number, color = '#593628') {
    add({ kind: 'text', text: value, x: left, y: top, w: width, h: 28, font_size: 14, color })
  }
  function drawLine(path: Point[], color: string, stroke = 1.5, closed = false) {
    const left = Math.min(...path.map(p => p.x)), top = Math.min(...path.map(p => p.y))
    const line = { kind: 'line', x: left, y: top, w: Math.max(...path.map(p => p.x)) - left,
      h: Math.max(...path.map(p => p.y)) - top, points: path.map(p => [p.x - left, p.y - top] as [number, number]), color, stroke, closed }
    add({ ...line, kind: 'line' })
  }
  const all = data.series.flatMap(series => series.values)
  const max = Math.max(0, ...all), min = Math.min(0, ...all), span = max - min || 1
  const format = (n: number) => new Intl.NumberFormat(undefined, { maximumFractionDigits: 2, notation: Math.abs(n) > 100_000 ? 'compact' : 'standard' }).format(n)
  const legendTop = y + h + 72
  data.series.forEach((series, i) => {
    const color = colors[i % colors.length]!, left = x + i * Math.max(92, w / data.series.length)
    add({ kind: 'rect', x: left, y: legendTop + 8, w: 14, h: 14, color, filled: true })
    label(series.name, left + 20, legendTop, Math.max(80, w / data.series.length - 22), color)
  })
  if (type === 'radar') {
    if (data.labels.length < 3) throw Error('A radar chart needs at least three categories.')
    const center = { x: at.x, y: at.y }, radius = Math.min(w, h) / 2 - 20
    const vertex = (i: number, scale: number) => ({ x: center.x + Math.cos(i * Math.PI * 2 / data.labels.length - Math.PI / 2) * radius * scale,
      y: center.y + Math.sin(i * Math.PI * 2 / data.labels.length - Math.PI / 2) * radius * scale })
    for (const ratio of [.25, .5, .75, 1]) drawLine(data.labels.map((_, i) => vertex(i, ratio)), '#b7ada3', 1, true)
    data.labels.forEach((category, i) => {
      drawLine([center, vertex(i, 1)], '#b7ada3', 1)
      const p = vertex(i, 1.2)
      label(category, p.x - 45, p.y - 14, 90)
    })
    data.series.forEach((series, i) => drawLine(series.values.map((value, index) => vertex(index, (value - min) / span)), colors[i % colors.length]!, 2.5, true))
    return output
  }
  const screenY = (value: number) => y + h - h * (value - min) / span
  for (let i = 0; i <= 5; i++) {
    const value = min + span * i / 5, lineY = screenY(value)
    drawLine([{ x, y: lineY }, { x: x + w, y: lineY }], '#b7ada3', 1)
    label(format(value), x - 76, lineY - 14, 72)
  }
  const zero = screenY(0)
  drawLine([{ x, y: zero }, { x: x + w, y: zero }], '#593628')
  drawLine([{ x, y }, { x, y: y + h }], '#593628')
  const cell = w / data.labels.length
  data.labels.forEach((name, i) => label(name, x + i * cell + 4, y + h + 12, cell - 8))
  data.series.forEach((series, i) => {
    const color = colors[i % colors.length]!
    if (type === 'bar') {
      const bar = cell * .72 / data.series.length
      series.values.forEach((value, index) => {
        const top = screenY(value)
        add({ kind: 'rect', x: x + cell * (index + .14) + i * bar, y: Math.min(top, zero), w: bar * .9,
          h: Math.max(1, Math.abs(top - zero)), color, filled: true, text: '' })
      })
    } else {
      const path = series.values.map((value, index) => ({ x: x + cell * (index + .5), y: screenY(value) }))
      if (path.length > 1) drawLine(path, color, 2.5)
      for (const point of path) add({ kind: 'ellipse', x: point.x - 4, y: point.y - 4, w: 8, h: 8, color, filled: true, stroke: 2 })
    }
  })
  if (output.length > MAX_BOARD_OBJECTS) throw Error('This chart would exceed the canvas object limit.')
  return output
}
