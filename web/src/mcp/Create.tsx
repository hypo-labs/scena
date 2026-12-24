import { Check, FileText, MousePointerClick, PanelsTopLeft, Send, TextSelect } from 'lucide-react'
import { useRef, useState } from 'react'
import { app } from './tools'
import './create.css'

const formats = [
  { id: 'document', name: 'Document', pt: 'Documento', icon: FileText,
    example: 'Compare two launch plans for our team.', examplePt: 'Compare dois planos de lançamento para a equipe.' },
  { id: 'interactive', name: 'Interactive', pt: 'Interativo', icon: MousePointerClick,
    example: 'Build a calculator for monthly hosting costs.', examplePt: 'Monte uma calculadora de custos mensais de hospedagem.' },
  { id: 'canvas', name: 'Canvas', pt: 'Canvas', icon: PanelsTopLeft,
    example: 'Map the steps from sign-up to checkout.', examplePt: 'Mapeie as etapas do cadastro até a compra.' },
] as const
type Format = typeof formats[number]['id']

// Swatches follow the palettes in the corresponding taste-* guides.
const tastes = [
  { name: 'Paper', description: 'Warm editorial', pt: 'Editorial em tons quentes' },
  { name: 'Folio', description: 'Long reads', pt: 'Leitura longa' },
  { name: 'Index', description: 'Swiss grid', pt: 'Grade suíça' },
  { name: 'Signal', description: 'Dark diagrams', pt: 'Diagramas em fundo escuro' },
  { name: 'Punch', description: 'Bold posters', pt: 'Cartazes vibrantes' },
] as const

function draft(format: Format, taste: string, brief: string, pt: boolean) {
  if (!brief) return ''
  if (format === 'canvas') {
    return pt
      ? `Leia o guia canvas do Scena com get_guide. Proponha um layout para um canvas privado.\n\n${brief}\n\nMostre o plano e aguarde minha aprovação antes de criar, editar ou compartilhar.`
      : `Read Scena’s canvas guide with get_guide. Propose a layout for a private canvas.\n\n${brief}\n\nShow me the plan and wait for my approval before creating, editing or sharing anything.`
  }
  const guides = `artifacts, starter-${format} ${pt ? 'e' : 'and'} taste-${taste}`
  const interactive = format === 'interactive'
  return pt
    ? `Use get_guide do Scena para ler ${guides}. Prepare ${interactive ? 'uma página interativa' : 'um documento'} em um único arquivo HTML.\n\n${brief}\n\nValide com inspect_html e taste="${taste}". Mostre o rascunho e aguarde minha aprovação antes de publicar ou compartilhar.`
    : `Use Scena’s get_guide to read ${guides}. Draft a standalone ${interactive ? 'interactive HTML page' : 'HTML document'}.\n\n${brief}\n\nCheck it with inspect_html and taste="${taste}". Show me the draft and wait for my approval before publishing or sharing.`
}

export function Create({ canCreateCanvas, pt }: { canCreateCanvas: boolean, pt: boolean }) {
  const [choice, setChoice] = useState<Format>('document')
  const [taste, setTaste] = useState<typeof tastes[number]>(tastes[0])
  const [brief, setBrief] = useState('')
  const [delivery, setDelivery] = useState<'ready' | 'sending' | 'sent' | 'failed'>('ready')
  const preview = useRef<HTMLTextAreaElement>(null)
  const options = formats.filter(item => item.id !== 'canvas' || canCreateCanvas)
  const format = options.find(item => item.id === choice) ?? formats[0]
  const prompt = draft(format.id, taste.name.toLowerCase(), brief.trim(), pt)
  const canSend = !!app.getHostCapabilities()?.message?.text
  const sending = delivery === 'sending'

  async function send() {
    if (!prompt || !canSend || delivery !== 'ready') return
    setDelivery('sending')
    try {
      const result = await app.sendMessage({ role: 'user', content: [{ type: 'text', text: prompt }] })
      setDelivery(result.isError ? 'failed' : 'sent')
    } catch {
      setDelivery('failed')
    }
  }

  return <div className="create mx-auto grid max-w-2xl gap-3" lang={pt ? 'pt-BR' : 'en'}>
    <div className="formats flex gap-1" role="group" aria-label={pt ? 'Formato' : 'Format'}>
      {options.map(({ id, name, pt: translated, icon: Icon }) =>
        <button key={id} disabled={sending} aria-pressed={format.id === id}
          onClick={() => { if (id !== format.id) { setChoice(id); setDelivery('ready') } }}>
          <Icon />{pt ? translated : name}
        </button>)}
    </div>
    <label className="grid gap-1">
      <strong>{pt ? 'Descrição' : 'Brief'}</strong>
      <textarea rows={2} value={brief} disabled={sending} placeholder={pt ? format.examplePt : format.example}
        onChange={event => { setBrief(event.target.value); setDelivery('ready') }} />
    </label>
    {format.id !== 'canvas' && <div role="group" aria-label={pt ? 'Estilo' : 'Taste'}>
      <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
        <strong>{pt ? 'Estilo' : 'Taste'}</strong>
        <small>{pt ? taste.pt : taste.description}</small>
      </div>
      <div className="grid grid-cols-5 gap-1.5">
        {tastes.map(item => <button className="taste" key={item.name} data-taste={item.name}
          disabled={sending} aria-pressed={taste === item} title={pt ? item.pt : item.description}
          onClick={() => { if (item !== taste) { setTaste(item); setDelivery('ready') } }}>
          <span className="sample" aria-hidden="true">Aa{taste === item && <Check />}</span>
          {item.name}
        </button>)}
      </div>
    </div>}
    <label className="grid gap-1">
      <strong>Prompt</strong>
      <textarea ref={preview} className="prompt" readOnly rows={4} value={prompt}
        placeholder={pt ? 'Descreva a ideia para ver o prompt.' : 'Enter a brief to preview your prompt.'} />
    </label>
    <div className="flex flex-wrap items-center justify-end gap-2">
      {delivery === 'sent' ? <span className="flex items-center gap-1" role="status">
        <Check />{pt ? 'Enviado ao chat' : 'Sent to chat'}
      </span> : canSend && delivery !== 'failed'
        ? <button className="primary" disabled={!prompt || sending} onClick={send}>
          <Send />{sending ? (pt ? 'Enviando…' : 'Sending…') : (pt ? 'Enviar ao chat' : 'Send to chat')}
        </button>
        : <>
          {delivery === 'failed' && <small role="alert">{pt ? 'Confira o chat antes de tentar de novo.' : 'Check the chat before trying again.'}</small>}
          <small className="mr-auto">{pt ? 'Copie e cole no chat.' : 'Copy and paste into chat.'}</small>
          <button className="primary" disabled={!prompt} onClick={() => { preview.current?.focus(); preview.current?.select() }}>
            <TextSelect />{pt ? 'Selecionar prompt' : 'Select prompt'}
          </button>
        </>}
    </div>
  </div>
}
