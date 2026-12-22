import MarkdownIt from 'markdown-it'
import type { Token } from 'markdown-it'
import { Fragment } from 'react'
import type { ReactNode } from 'react'

// Enable only the syntax supported in conversation bodies. Image tokens are
// recognized so their labels can be displayed without loading external content.
const markdown = new MarkdownIt('zero', { html: false, breaks: true }).enable([
  'emphasis', 'backticks', 'fence', 'list', 'link', 'image', 'escape', 'entity', 'newline',
])
markdown.validateLink = destination => {
  if (!/^(https?:\/\/|mailto:)/i.test(destination)) return false
  try { return ['http:', 'https:', 'mailto:'].includes(new URL(destination).protocol) }
  catch { return false }
}

export const markdownHint = 'Markdown supported.'

function textContent(tokens: Token[]): string {
  return tokens.map(token => {
    if (token.type === 'image') return token.content
    if (token.children) return textContent(token.children)
    if (token.type === 'softbreak' || token.type === 'hardbreak' || (token.block && token.nesting === -1)) return '\n'
    return token.content
  }).join('')
}

export function messageMarkdownText(body: string): string {
  return textContent(markdown.parse(body, {}))
}

function renderTokens(tokens: Token[], summary: boolean): ReactNode[] {
  const stream = tokens.values()
  let key = 0
  function renderLevel(): ReactNode[] {
    const nodes: ReactNode[] = []
    for (const token of stream) {
      if (token.nesting === -1) break
      const children = token.nesting === 1 ? renderLevel() : undefined
      nodes.push(<Fragment key={key++}>{renderToken(token, children, summary)}</Fragment>)
    }
    return nodes
  }
  return renderLevel()
}

function renderToken(token: Token, children: ReactNode, summary: boolean): ReactNode {
  switch (token.type) {
    case 'inline': return renderTokens(token.children ?? [], summary)
    case 'text': return token.content
    case 'softbreak': return '\n'
    case 'hardbreak': return <br />
    case 'strong_open': return <strong>{children}</strong>
    case 'em_open': return <em>{children}</em>
    case 'code_inline': return <code className="rounded-sm bg-active px-0.5 font-mono text-[.9em]">{token.content}</code>
    case 'fence': return summary ? <span className="block font-mono">{token.content}</span> :
      <pre className="m-0 max-w-full overflow-x-auto rounded-control bg-active p-2 whitespace-pre"><code className="font-mono text-[.875em]">{token.content}</code></pre>
    case 'link_open': {
      const href = token.attrGet('href')
      return summary || typeof href !== 'string' || !markdown.validateLink(href) ? <span className="underline">{children}</span> :
        <a href={href} target="_blank" rel="noopener noreferrer" className="text-action underline underline-offset-2">{children}</a>
    }
    case 'image': return token.content
    case 'paragraph_open': return token.hidden ? children : summary ? <span className="block">{children}</span> : <p className="m-0">{children}</p>
    case 'bullet_list_open': return summary ? <span className="block">{children}</span> : <ul className="m-0 list-disc ps-5">{children}</ul>
    case 'ordered_list_open': return summary ? <span className="block">{children}</span> :
      <ol start={Number(token.attrGet('start') ?? 1)} className="m-0 list-decimal ps-5">{children}</ol>
    case 'list_item_open': return summary ? <span className="block">{children}</span> : <li>{children}</li>
    default: return children ?? token.content
  }
}

export function MessageMarkdown({ body, summary = false }: { body: string, summary?: boolean }) {
  const content = renderTokens(markdown.parse(body, {}), summary)
  return summary ? <>{content}</> : <div className="min-w-0 whitespace-pre-wrap space-y-2 [overflow-wrap:anywhere]">{content}</div>
}
