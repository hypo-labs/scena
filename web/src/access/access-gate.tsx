import { instanceName } from '../instance'
import { ArrowRight } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { BrandLockup } from '../ui/review-theme'

export function AccessGate({ heading, emphasis, description, children }: {
  heading: string, emphasis?: string, description?: string, children?: ReactNode,
}) {
  const title = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    document.title = instanceName
    title.current?.focus({ preventScroll: true })
  }, [heading, emphasis])

  return <div className="access-gate-scroll">
    <main data-surface="access" className="access-gate">
      <section className="access-gate-content" aria-labelledby="access-heading">
        <BrandLockup />
        <h1 id="access-heading" ref={title} tabIndex={-1}>{heading}{emphasis && <> <em>{emphasis}</em></>}</h1>
        {description && <p className="access-gate-description">{description}</p>}
        {children}
      </section>
    </main>
  </div>
}

type ActionVariant = 'primary' | 'outline' | 'plain'

const actionClasses = {
  primary: 'access-button review-button review-button-primary',
  outline: 'access-button review-button access-button-outline',
  plain: 'access-button review-button access-button-plain',
}

function ActionContent({ variant, children }: { variant: ActionVariant, children: ReactNode }) {
  return <>{children}{variant === 'primary' && <ArrowRight aria-hidden="true" size={16} strokeWidth={1.7} />}</>
}

export function AccessButton({ variant = 'primary', type = 'button', children, ...props }:
  Omit<ComponentProps<'button'>, 'className'> & { variant?: ActionVariant }) {
  return <button {...props} type={type} className={actionClasses[variant]}>
    <ActionContent variant={variant}>{children}</ActionContent>
  </button>
}

export function AccessLink({ variant = 'primary', href, children }: {
  variant?: ActionVariant, href: string, children: ReactNode,
}) {
  return <a className={actionClasses[variant]} href={href}>
    <ActionContent variant={variant}>{children}</ActionContent>
  </a>
}
