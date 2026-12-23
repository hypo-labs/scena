import { Check, Monitor, Moon, Sun } from 'lucide-react'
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
type Preference = Theme | 'system'
const modes = [
  { value: 'system', label: 'Automatic', Icon: Monitor },
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
] as const
const themeKey = 'scena/review-theme'
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)')
const ThemeContext = createContext({ theme: 'light' as Theme, preference: 'system' as Preference, choose: (_next: Preference) => {} })

function storedTheme(): Preference {
  try {
    const value = localStorage.getItem(themeKey)
    if (value === 'light' || value === 'dark') return value
  } catch {}
  return 'system'
}

export function ReviewTheme({ children }: { children: ReactNode }) {
  const [preference, setPreference] = useState(storedTheme)
  const [systemDark, setSystemDark] = useState(() => systemTheme.matches)
  const theme = preference === 'system' ? (systemDark ? 'dark' : 'light') : preference

  useLayoutEffect(() => {
    const update = () => setSystemDark(systemTheme.matches)
    systemTheme.addEventListener('change', update)
    return () => systemTheme.removeEventListener('change', update)
  }, [])

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  function choose(next: Preference) {
    setPreference(next)
    try { localStorage.setItem(themeKey, next) } catch {}
  }
  return <ThemeContext.Provider value={{ theme, preference, choose }}>{children}</ThemeContext.Provider>
}

export function useReviewTheme() {
  return useContext(ThemeContext)
}

export function ThemeOptions() {
  const { preference, choose } = useReviewTheme()
  return <Menu.RadioGroup aria-label="Color theme" value={preference} onValueChange={choose}>
    <div className="px-2.5 py-1 text-xs text-muted">Color theme</div>
    {modes.map(({ value, label, Icon }) =>
      <Menu.RadioItem key={value} value={value} closeOnClick className={menuItem + ' gap-2'}>
        <Icon aria-hidden size={16} />{label}
        <Menu.RadioItemIndicator className="ml-auto"><Check aria-hidden size={16} /></Menu.RadioItemIndicator>
      </Menu.RadioItem>)}
  </Menu.RadioGroup>
}

export function ThemeMenu({ showLabel = false }: { showLabel?: boolean }) {
  const { preference } = useReviewTheme()
  const mode = modes.find(mode => mode.value === preference)!
  const title = 'Color theme · ' + mode.label
  return <Menu.Root>
    <Menu.Trigger className={buttonClass + (showLabel ? ' catalog-theme inline-flex items-center gap-1.5' : ' grid place-items-center')} aria-label={title} title={title}>
      <mode.Icon aria-hidden size={18} />
      {showLabel && <span>{mode.label}</span>}
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Positioner data-ui side="bottom" align="end" sideOffset={4} className="z-20">
        <Menu.Popup className={menuPopup}><ThemeOptions /></Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
}

export function BrandLockup() {
  const { theme } = useReviewTheme()
  return <span role="img" aria-label="Scena" className="brand-lockup inline-block">
    <span aria-hidden="true" dangerouslySetInnerHTML={{ __html: theme === 'dark' ? darkMark : lightMark }} />
  </span>
}

function AccountMenu({ account, manager }: { account: HostedAccount, manager?: boolean }) {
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
          {(account.session.user.instance_admin || manager) && <Menu.Item className={menuItem} onClick={() => { location.href = "/administration" }}>Administration</Menu.Item>}
          <Menu.Item className={menuItem} onClick={account.onSignOut}>Sign out</Menu.Item>
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
}

export function CatalogHeader({ account, manager, actions, children }: {
  account?: HostedAccount, manager?: boolean, actions?: ReactNode, children?: ReactNode,
}) {
  const { theme } = useReviewTheme()
  return <header className="catalog-bar flex shrink-0 items-center justify-between">
    <div className="catalog-brand">
    <a href="/" aria-label="Scena · All artifacts" className="inline-grid place-items-center rounded-control">
      <img src={theme === 'dark' ? darkSymbol : lightSymbol} width={26} height={22} alt="Scena" />
    </a>
    <span className="catalog-separator" aria-hidden="true" />
    {children}
    </div>
    <div className="catalog-header-actions flex items-center">
      <ThemeMenu showLabel />
      {actions}
      {account && <AccountMenu account={account} manager={manager} />}
    </div>
  </header>
}
