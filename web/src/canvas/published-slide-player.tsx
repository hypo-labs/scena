import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { ChevronLeft, ChevronRight, Maximize, RotateCcw } from 'lucide-react'
import { buttonClass } from '../ui/controls'
import { ReviewTheme } from '../ui/review-theme'
import { writePdf, writePowerPoint } from './slide-export'
import '../theme.css'
import './presentation.css'
import './published-slides.css'

type Publication = { deck: { slides: string[][] }, allow_download: boolean }
const id = location.pathname.split('/').at(-1)!
const path = '/api/slides/' + encodeURIComponent(id)
const key = 'scena/published-slides/' + id
function capability() {
  const fragment = location.hash.slice(1)
  try {
    if (/^[a-f0-9]{64}$/.test(fragment)) {
      sessionStorage.setItem(key, fragment)
      history.replaceState(null, '', location.pathname)
      return fragment
    }
    return sessionStorage.getItem(key) ?? ''
  } catch { return fragment }
}
const token = capability()
function read(suffix: string, signal?: AbortSignal) {
  return fetch(path + suffix, { credentials: 'omit', cache: 'no-store', headers: { 'X-Scena-Slides': token },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000) })
}

function PublishedPlayer() {
  const [publication, setPublication] = useState<Publication>()
  const [unavailable, setUnavailable] = useState(false)
  const [index, setIndex] = useState(0)
  const [step, setStep] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    function missing() {
      setPublication(undefined)
      setUnavailable(true)
    }
    async function check() {
      try {
        if (!(await read('/status', controller.signal)).ok) { missing(); return }
        timer = window.setTimeout(check, 3000)
      } catch { if (!controller.signal.aborted) missing() }
    }
    async function load() {
      try {
        const response = await read('', controller.signal)
        if (!response.ok) throw Error()
        const data = await response.json() as Publication
        if (controller.signal.aborted) return
        setPublication(data)
        timer = window.setTimeout(check, 3000)
      } catch { if (!controller.signal.aborted) missing() }
    }
    void load()
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [])
  const slides = publication?.deck.slides ?? []
  const pages = slides[index] ?? []
  const canNext = step < pages.length - 1 || index < slides.length - 1
  const canBack = step > 0 || index > 0
  function next() {
    if (step < pages.length - 1) setStep(step + 1)
    else if (index < slides.length - 1) { setIndex(index + 1); setStep(0) }
  }
  function back() {
    if (step > 0) setStep(step - 1)
    else if (index > 0) { setIndex(index - 1); setStep(slides[index - 1]!.length - 1) }
  }
  async function download(format: 'pdf' | 'pptx') {
    if (!publication?.allow_download || exporting) return
    setExporting(true)
    setError('')
    try {
      if (!(await read('/status')).ok) throw Error('This presentation is no longer available.')
      const finalPages = await Promise.all(slides.map(async slide => {
        const data = slide.at(-1)!
        const image = new Image()
        image.src = data
        await image.decode()
        return { data, aspect: image.naturalWidth / image.naturalHeight }
      }))
      if (!(await read('/status')).ok) throw Error('This presentation is no longer available.')
      await (format === 'pdf' ? writePdf('Presentation', finalPages) : writePowerPoint('Presentation', finalPages))
    } catch (error) { setError(error instanceof Error ? error.message : 'Export failed.') }
    finally { setExporting(false) }
  }
  return <main data-surface="slides" className="published-slides" data-download={publication?.allow_download || undefined} tabIndex={0} onKeyDown={event => {
    if (event.target instanceof HTMLSelectElement) return
    if (event.key === 'ArrowRight') { event.preventDefault(); next() }
    if (event.key === 'ArrowLeft') { event.preventDefault(); back() }
  }}>
    {publication ? <>
      <div className="published-slide-image" aria-live="polite">
        <img draggable={false} onContextMenu={event => { if (!publication.allow_download) event.preventDefault() }}
          alt={`Slide ${index + 1} of ${slides.length}, reveal ${step + 1} of ${pages.length}`} src={pages[step]} />
      </div>
      <footer className="presentation-footer">
        <nav className="presentation-dock" aria-label="Presentation controls">
          <button className={buttonClass} onClick={back} disabled={!canBack} aria-label="Back"><ChevronLeft /></button>
          <select aria-label="Jump to slide" value={index} onChange={event => { setIndex(Number(event.target.value)); setStep(0) }}>
            {slides.map((_, at) => <option key={at} value={at}>{at + 1} / {slides.length}</option>)}
          </select>
          <button className={buttonClass} onClick={next} disabled={!canNext} aria-label="Next"><ChevronRight /></button>
          {pages.length > 1 && <span className="published-slide-step" aria-label="Reveal step">{step + 1}/{pages.length}</span>}
          <button className={buttonClass} aria-label="Restart presentation" onClick={() => { setIndex(0); setStep(0) }}><RotateCcw /></button>
          <button className={buttonClass} aria-label="Fullscreen" disabled={!document.fullscreenEnabled} onClick={() => {
            void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {})
          }}><Maximize /></button>
          {publication.allow_download && <>
            <button className={buttonClass} disabled={exporting} onClick={() => void download('pdf')}>Export PDF</button>
            <button className={buttonClass} disabled={exporting} onClick={() => void download('pptx')}>Export PPTX</button>
          </>}
        </nav>
      </footer>
      {error && <p role="alert" className="published-slide-error">{error}</p>}
    </> : <p role="status">{unavailable ? 'This presentation is unavailable or its link has expired.' : 'Loading presentation…'}</p>}
  </main>
}

createRoot(document.getElementById('root')!).render(<ReviewTheme><PublishedPlayer /></ReviewTheme>)
