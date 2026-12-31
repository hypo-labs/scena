// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

async function load(metadata: Record<string, string>) {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  document.documentElement.dataset.branded = ''
  for (const [key, content] of Object.entries(metadata)) {
    const meta = document.createElement('meta')
    meta.name = 'scena-' + key
    meta.content = content
    document.head.append(meta)
  }
  return import('../src/ui/review-theme')
}

afterEach(() => {
  cleanup()
  vi.resetModules()
  vi.unstubAllGlobals()
  document.head.replaceChildren()
  delete document.documentElement.dataset.branded
})

test('a palette alone keeps the standard artwork', async () => {
  const { BrandLockup, BrandSymbol } = await load({})
  render(<><BrandLockup /><BrandSymbol /></>)
  const images = screen.getAllByRole('img', { name: 'Scena' })
  expect(images.map(image => image.getAttribute('src'))).toEqual([
    expect.stringContaining('scena-lockup-light'), expect.stringContaining('scena-symbol-light'),
  ])
})

test('a name alone replaces the lockup, symbol and exported watermark with text', async () => {
  const name = 'Lab & <Studio>'
  const { BrandLockup, BrandSymbol } = await load({ name })
  const { container } = render(<><BrandLockup /><BrandSymbol /></>)
  expect(container.querySelector('img')).toBeNull()
  expect(screen.getByRole('img', { name }).textContent).toBe('L')
  expect(screen.getByText(name)).toBeTruthy()

  const { renderDrawingSvg } = await import('../src/canvas/drawing-export')
  const { svg } = await renderDrawingSvg([], new Map(), vi.fn(), {
    frame: { x: 0, y: 0, w: 300, h: 200 }, watermark: true, scale: 1, padding: 0, dark: false, background: false,
  })
  expect(svg).toContain('Lab &amp; &lt;Studio&gt;')
  const { writeLibrary } = await import('../src/canvas/interchange')
  expect(writeLibrary([]).source).toBe(name)
})

test('the selected theme controls artwork and the favicon with a per-image fallback', async () => {
  const icon = 'data:image/png;base64,AA=='
  const dark = 'data:image/png;base64,AQ=='
  const logo = 'data:image/png;base64,Ag=='
  const { BrandLockup, BrandSymbol, ReviewTheme } = await load({ name: 'Lab', icon, 'icon-dark': dark, logo })
  document.head.insertAdjacentHTML('beforeend', '<link rel="icon"><link rel="icon" media="(prefers-color-scheme: dark)">')
  vi.stubGlobal('localStorage', { getItem: () => 'dark' })
  render(<ReviewTheme><BrandLockup /><BrandSymbol /></ReviewTheme>)
  const images = screen.getAllByRole('img', { name: 'Lab' })
  expect(images.map(image => image.getAttribute('src'))).toEqual([logo, dark])
  expect(document.head.querySelectorAll('link[rel="icon"]')).toHaveLength(1)
  expect(document.head.querySelector('link[rel="icon"]')?.getAttribute('href')).toBe(dark)
  expect(document.head.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(getComputedStyle(document.body).backgroundColor)
})
