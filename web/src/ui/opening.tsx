import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import { BrandLockup } from './review-theme'
import './opening.css'

const SetOpening = createContext<(opening: boolean) => void>(() => {})

// Each route has one active loading step. Hand off before paint so the logo
// and progress animation stay mounted across session, invitation and data reads.
export function Opening() {
  const setOpening = useContext(SetOpening)
  useLayoutEffect(() => {
    setOpening(true)
    return () => setOpening(false)
  }, [setOpening])
  return null
}

export function OpeningScreen({ children, label }: { children: ReactNode, label: string }) {
  const [opening, setOpening] = useState<boolean>()
  return <SetOpening value={setOpening}>
    {children}
    {opening !== undefined && <div data-surface="opening" className="app-opening" role="status" aria-hidden={!opening}>
      <div>
        <BrandLockup />
        <span className="sr-only">{label}</span>
      </div>
    </div>}
  </SetOpening>
}
