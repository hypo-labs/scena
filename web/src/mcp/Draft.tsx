import { FileCheck2 } from 'lucide-react'
import { Preview } from './Preview'
import { str, type Data } from './tools'

// A draft has no review id or read grant. Only show the exact bytes returned
// with this inspection. Never fetch a revision or replay an earlier input.
export function Draft({ data, pt }: { data: Data, pt: boolean }) {
  const html = str(data.preview)
  const taste = str(data.taste)
  const bytes = typeof data.bytes === 'number' ? data.bytes : 0
  const origins = Array.isArray(data.connect_requested) ? data.connect_requested.length : 0
  return <>
    <div className="review-nav" role="status">
      <FileCheck2 />
      <strong>{pt ? 'HTML validado' : 'HTML validated'}</strong>
      {taste && <small className="capitalize">{taste}</small>}
      {bytes > 0 && <small>{Math.ceil(bytes / 1024)} KiB</small>}
      <small className="ml-auto">{origins > 0
        ? (pt ? 'Acesso externo bloqueado' : 'External access blocked')
        : (pt ? 'Sem scripts' : 'Scripts off')}</small>
    </div>
    <div className="preview-stage">
      {html ? <Preview html={html} /> : <p className="notice">{pt
        ? 'A prévia não está disponível neste chat. O rascunho foi validado e continua sem publicar.'
        : 'No inline preview is available for this draft. It passed validation and remains unpublished.'}</p>}
    </div>
  </>
}
