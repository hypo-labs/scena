import { ArrowRight } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { BrandLockup } from '../ui/review-theme'

export function AccessGate({ heading, emphasis, description, children }: {
  heading: string, emphasis?: string, description?: string, children?: ReactNode,
}) {
  const title = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    document.title = 'Scena'
    title.current?.focus({ preventScroll: true })
  }, [heading, emphasis])

  return <div className="access-gate-scroll">
    <main className="access-gate">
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

function ActionContent({ variant, children }: { variant: ActionVariant, children: ReactNode }) {
  return <>{children}{variant === 'primary' && <ArrowRight aria-hidden="true" size={18} strokeWidth={1.55} />}</>
}

export function AccessButton({ variant = 'primary', type = 'button', children, ...props }:
  Omit<ComponentProps<'button'>, 'className'> & { variant?: ActionVariant }) {
  return <button {...props} type={type} className={'access-button access-button-' + variant}>
    <ActionContent variant={variant}>{children}</ActionContent>
  </button>
}

export function AccessLink({ variant = 'primary', href, children }: {
  variant?: ActionVariant, href: string, children: ReactNode,
}) {
  return <a className={'access-button access-button-' + variant} href={href}>
    <ActionContent variant={variant}>{children}</ActionContent>
  </a>
}
