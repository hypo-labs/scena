import { Menu } from '@base-ui/react/menu'
import type { ComponentProps } from 'react'

const menuPopup = 'review-menu grid min-w-[154px] max-w-[min(19rem,calc(100vw-16px))] rounded-surface border border-solid ' +
  'border-border bg-panel p-1 text-sm text-ink shadow-lift [overflow-wrap:anywhere]'

// Share item styling with Menu.RadioItem, Menu.CheckboxItem and Menu.LinkItem.
export const menuItem = 'review-menu-item flex min-h-(--control-target) cursor-pointer items-center gap-2 rounded-control px-2.5 ' +
  'data-disabled:cursor-not-allowed data-disabled:text-muted'

type MenuItemProps = Omit<ComponentProps<typeof Menu.Item>, 'className'> & { className?: string }
type MenuPopupProps = Omit<ComponentProps<typeof Menu.Popup>, 'className'> & { className?: string }

export function MenuItem({ className = '', ...props }: MenuItemProps) {
  return <Menu.Item {...props} className={menuItem + ' ' + className} />
}

export function MenuPopup({ className = '', ...props }: MenuPopupProps) {
  return <Menu.Popup {...props} className={menuPopup + ' ' + className} />
}
