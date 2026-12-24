// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { ComposerField } from '../src/threads/composer-field'
import { markdownHint } from '../src/threads/message-markdown'

afterEach(cleanup)

test('each composer describes its own limit and keeps the Markdown hint when the error clears', () => {
  const fields = (excess: number) => <>
    <ComposerField kind="comment" excess={excess} />
    <ComposerField kind="reply" excess={2} />
  </>
  const view = render(fields(1))
  const comment = screen.getByRole('textbox', { name: 'Comment', description: markdownHint + ' Remove 1 character to post.' })
  const reply = screen.getByRole('textbox', { name: 'Reply', description: markdownHint + ' Remove 2 characters to post.' })
  expect(comment.getAttribute('aria-invalid')).toBe('true')
  view.rerender(fields(0))
  expect(screen.getByRole('textbox', { name: 'Comment', description: markdownHint })).toBe(comment)
  expect(comment.getAttribute('aria-invalid')).toBe('false')
  expect(reply.getAttribute('aria-invalid')).toBe('true')
})
