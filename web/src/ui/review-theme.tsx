import { artwork, customIdentity, instanceName } from '../instance'
import { Monitor, Moon, Sun } from 'lucide-react'
import { createContext, useContext, useLayoutEffect, useState } from 'react'
import type { ReactNode } from 'react'
import darkMark from '../assets/scena-lockup-dark.svg?no-inline'
import lightMark from '../assets/scena-lockup-light.svg?no-inline'
import darkSymbol from '../assets/scena-symbol-dark.svg?no-inline'
import lightSymbol from '../assets/scena-symbol-light.svg?no-inline'
import { Menu } from '@base-ui/react/menu'
import type { HostedAccount } from '../access/hosted-app'
import { buttonClass, Icon } from './controls'
import { menuItem, MenuItem, MenuPopup } from './menu'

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
    if (!document.documentElement.hasAttribute('data-branded')) return
    const color = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]') ?? document.createElement('meta')
    color.name = 'theme-color'
    color.content = getComputedStyle(document.body).backgroundColor
    if (!color.isConnected) document.head.append(color)
    const { icon } = artwork(theme)
    if (icon) {
      // The explicit app preference takes precedence over the browser's media query.
      document.head.querySelector('link[rel="icon"][media]')?.remove()
      const link = document.head.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? document.createElement('link')
      link.rel = 'icon'
      link.type = 'image/png'
      link.href = icon
      if (!link.isConnected) document.head.append(link)
    }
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
    {modes.map(({ value, label, Icon: ModeIcon }) =>
      <Menu.RadioItem key={value} value={value} closeOnClick className={menuItem}>
        <Icon name={ModeIcon} />{label}
        <Menu.RadioItemIndicator className="ml-auto"><Icon name="check" /></Menu.RadioItemIndicator>
      </Menu.RadioItem>)}
  </Menu.RadioGroup>
}

export function ThemeMenu({ showLabel = false }: { showLabel?: boolean }) {
  const { preference } = useReviewTheme()
  const mode = modes.find(mode => mode.value === preference)!
  const title = 'Color theme · ' + mode.label
  return <Menu.Root>
    <Menu.Trigger className={buttonClass + (showLabel ? ' catalog-theme inline-flex items-center gap-1.5' : ' grid place-items-center')} aria-label={title} title={title}>
      <Icon name={mode.Icon} />
      {showLabel && <span>{mode.label}</span>}
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Positioner data-ui side="bottom" align="end" sideOffset={4} className="z-20">
        <MenuPopup><ThemeOptions /></MenuPopup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
}

export function BrandLockup() {
  const { theme } = useReviewTheme()
  const { logo, icon } = artwork(theme)
  if (!customIdentity) return <img className="brand-lockup inline-block" src={theme === 'dark' ? darkMark : lightMark} alt={instanceName} />
  if (logo) return <img className="brand-lockup inline-block max-h-14 object-contain [aspect-ratio:auto]" src={logo} alt={instanceName} />
  return <strong className="brand-lockup inline-block max-w-[80vw] text-center text-lg [overflow-wrap:anywhere]">
    {icon && <img className="mr-2 inline-block size-6 object-contain align-middle" src={icon} alt="" />}
    {instanceName}
  </strong>
}

export function BrandSymbol({ small, decorative }: { small?: boolean, decorative?: boolean }) {
  const { theme } = useReviewTheme()
  const src = customIdentity ? artwork(theme).icon : theme === 'dark' ? darkSymbol : lightSymbol
  if (!src) return <span className="font-bold text-action" aria-hidden={decorative} aria-label={decorative ? undefined : instanceName} role="img">
    {Array.from(instanceName)[0]}
  </span>
  return <img className="object-contain" src={src} width={small ? 20 : 26} height={small ? 17 : 22} alt={decorative ? '' : instanceName} />
}

function AccountMenu({ account, manager }: { account: HostedAccount, manager?: boolean }) {
  const { name, email } = account.session.user
  const label = name || email || 'Account'
  const initials = label.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase()
  return <Menu.Root>
    <Menu.Trigger className={buttonClass + ' grid place-items-center px-0 py-0'} aria-label={'Account · ' + label}>
      <span aria-hidden="true" className="grid size-[33px] place-items-center rounded-control bg-avatar text-xs font-[650] text-action">
        {initials}
      </span>
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-20">
        <MenuPopup>
          <div className="access-menu-account">
            <strong>{label}</strong>
            {name && email && <span>{email}</span>}
          </div>
          {(account.session.user.instance_admin || manager) && <MenuItem onClick={() => { location.href = "/administration" }}>Administration</MenuItem>}
          <MenuItem onClick={account.onSignOut}>Sign out</MenuItem>
        </MenuPopup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
}

export function CatalogHeader({ account, manager, actions, children }: {
  account?: HostedAccount, manager?: boolean, actions?: ReactNode, children?: ReactNode,
}) {
  const { theme } = useReviewTheme()
  const { logo, icon } = artwork(theme)
  return <header className="catalog-bar flex shrink-0 items-center justify-between">
    <div className="catalog-brand">
    <a href="/" aria-label={instanceName + ' · Home'} className="inline-grid place-items-center rounded-control">
      {logo && <img src={logo} alt={instanceName} className="catalog-logo" />}
      {(!logo || icon) && <BrandSymbol />}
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
