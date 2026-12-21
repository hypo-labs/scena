import { ArrowRight } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { BrandLockup } from '../ui/review-theme'
import { brandName } from '../ui/brand'
import leftRibbon from './gate-ribbon-left.svg?no-inline'
import rightRibbon from './gate-ribbon-right.svg?no-inline'

export function AccessGate({ heading, emphasis, description, children }: {
  heading: string, emphasis?: string, description?: string, children?: ReactNode,
}) {
  const title = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    document.title = brandName
    title.current?.focus({ preventScroll: true })
  }, [heading, emphasis])

  return <div className="access-gate-scroll">
    <main className="access-gate">
      <div className="access-ribbons" aria-hidden="true">
        <Ribbon side="left" image={leftRibbon} />
        <Ribbon side="right" image={rightRibbon} />
      </div>
      <section className="access-gate-content" aria-labelledby="access-heading">
        <BrandLockup />
        <h1 id="access-heading" ref={title} tabIndex={-1}>{heading}{emphasis && <> <em>{emphasis}</em></>}</h1>
        {description && <p className="access-gate-description">{description}</p>}
        {children}
      </section>
    </main>
  </div>
}

function Ribbon({ side, image }: { side: 'left' | 'right', image: string }) {
  return <div className={'access-ribbon access-ribbon-layers access-ribbon-' + side}>
    <img className="access-ribbon-upper" src={image} alt="" />
    <img className="access-ribbon-lower" src={image} alt="" />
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
