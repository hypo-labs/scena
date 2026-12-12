import { createContext, useContext, useLayoutEffect, useState } from 'react'
import type { ReactNode } from 'react'
import darkMark from '../assets/scena-lockup-dark.svg?raw'
import lightMark from '../assets/scena-lockup-light.svg?raw'
import darkSymbol from '../assets/scena-symbol-dark.svg?no-inline'
import lightSymbol from '../assets/scena-symbol-light.svg?no-inline'
import { Menu } from '@base-ui/react/menu'
import type { HostedAccount } from '../access/hosted-app'
import { buttonClass } from './review-controls'
import { menuItem, menuPopup } from './menu'

type Theme = 'light' | 'dark'
const themeKey = 'scena/review-theme'
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')
const ThemeContext = createContext({ theme: 'light' as Theme, automatic: false, choose: (_next: Theme) => {} })

function storedTheme(): Theme | null {
  try {
    const value = localStorage.getItem(themeKey)
    if (value === 'light' || value === 'dark') return value
  } catch {}
  return null
}

export function ReviewTheme({ children, automatic = false }: { children: ReactNode, automatic?: boolean }) {
  const [preference, setPreference] = useState(storedTheme)
  const [systemDark, setSystemDark] = useState(() => systemTheme.matches)
  const theme = (!automatic && preference) || (systemDark ? 'dark' : 'light')

  useLayoutEffect(() => {
    const update = () => setSystemDark(systemTheme.matches)
    systemTheme.addEventListener('change', update)
    return () => systemTheme.removeEventListener('change', update)
  }, [])

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  function choose(next: Theme) {
    if (automatic) return
    setPreference(next)
    try { localStorage.setItem(themeKey, next) } catch {}
  }
  return <ThemeContext.Provider value={{ theme, automatic, choose }}>{children}</ThemeContext.Provider>
}

export function useReviewTheme() {
  return useContext(ThemeContext)
}

export function BrandLockup() {
  const { theme } = useReviewTheme()
  return <span role="img" aria-label="Scena" className="brand-lockup inline-block">
    <span aria-hidden="true" dangerouslySetInnerHTML={{ __html: theme === 'dark' ? darkMark : lightMark }} />
  </span>
}

function AccountMenu({ account }: { account: HostedAccount }) {
  const { name, email } = account.session.user
  const label = name || email || 'Account'
  const initials = label.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase()
  return <Menu.Root>
    <Menu.Trigger className={buttonClass + ' grid place-items-center px-0 py-0'} aria-label={'Account · ' + label}>
      <span aria-hidden="true" className="grid size-[26px] place-items-center rounded-full bg-avatar text-[11px] font-[650] text-action">
        {initials}
      </span>
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-20">
        <Menu.Popup className={menuPopup}>
          <div className="access-menu-account">
            <strong>{label}</strong>
            {name && email && <span>{email}</span>}
          </div>
          <Menu.Item className={menuItem} onClick={account.onSignOut}>Sign out</Menu.Item>
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
}

export function CatalogHeader({ account, children }: {
  account?: HostedAccount, children?: ReactNode,
}) {
  const { theme } = useReviewTheme()
  return <header className="brand-bar flex shrink-0 items-center justify-between">
    <a href="/" aria-label="Scena · All artifacts" className="grid size-11 place-items-center rounded-control">
      <img src={theme === 'dark' ? darkSymbol : lightSymbol} width={26} height={22} alt="Scena" />
    </a>
    <div className="flex items-center">
      {children}
      {account && <AccountMenu account={account} />}
    </div>
  </header>
}
