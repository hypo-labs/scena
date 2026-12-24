import { useId, type ComponentProps } from 'react'
import { markdownHint } from './message-markdown'

export const composerField = 'review-field block w-full rounded-control px-2.5 py-2 text-base text-ink placeholder:text-muted'
export const composerActions = 'flex flex-wrap items-center justify-end gap-1 phone:[&>button:last-child]:w-full'

type ComposerFieldProps = Pick<ComponentProps<'textarea'>, 'value' | 'onChange' | 'readOnly' | 'onKeyDown'> & {
  kind: 'comment' | 'reply'
  excess: number
}

export function ComposerField({ kind, excess, ...props }: ComposerFieldProps) {
  const id = useId()
  const hint = id + '-markdown'
  const limit = id + '-limit'
  const comment = kind === 'comment'
  return <>
    <label htmlFor={id} className="block text-sm font-semibold">{comment ? 'Comment' : 'Reply'}</label>
    <textarea {...props} id={id} data-tour={comment ? 'comment' : undefined} rows={2}
      placeholder={comment ? 'What should change?' : 'Add a reply…'}
      aria-invalid={excess > 0} aria-describedby={excess > 0 ? `${hint} ${limit}` : hint}
      className={composerField +
        ' h-[68px] min-h-[68px] max-h-[130px] resize-y phone:min-h-[98px] phone:max-h-none phone:resize-none' +
        (comment ? ' phone:flex-1' : '')} />
    <small id={hint} className="block text-xs text-muted">{markdownHint}</small>
    {excess > 0 && <small id={limit} className="block text-xs text-danger">
      Remove {excess} {excess === 1 ? 'character' : 'characters'} to post.
    </small>}
  </>
}
