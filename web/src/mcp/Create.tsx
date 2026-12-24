import { Check, FileText, MousePointerClick, PanelsTopLeft, Paperclip, Send, TextSelect } from 'lucide-react'
import { useRef, useState } from 'react'
import { BlankCanvas, type BlankProps } from './BlankCanvas'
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
  { name: 'Paper', fonts: 'Fraunces + Instrument Sans', description: 'Warm editorial', pt: 'Editorial em tons quentes' },
  { name: 'Folio', fonts: 'Literata + Manrope', description: 'Long reads', pt: 'Leitura longa' },
  { name: 'Index', fonts: 'Archivo + IBM Plex Mono', description: 'Swiss grid', pt: 'Grade suíça' },
  { name: 'Signal', fonts: 'Space Grotesk + IBM Plex Mono', description: 'Dark diagrams', pt: 'Diagramas em fundo escuro' },
  { name: 'Punch', fonts: 'Barlow Condensed Black + Archivo Black + DM Sans', description: 'Bold posters', pt: 'Cartazes vibrantes' },
] as const

function draft(format: Format, taste: string | undefined, brief: string, pt: boolean) {
  if (!brief) return ''
  const subject = `${pt ? 'Descrição' : 'Brief'} — ${JSON.stringify(brief)}`
  if (format === 'canvas') {
    return pt
      ? `Leia os guias skill e canvas do Scena com get_guide. Proponha um layout para um canvas privado.\n\n${subject}\n\nMostre o plano e aguarde minha aprovação antes de criar, editar ou compartilhar.`
      : `Read Scena’s skill and canvas guides with get_guide. Propose a layout for a private canvas.\n\n${subject}\n\nShow me the plan and wait for my approval before creating, editing or sharing anything.`
  }
  const starter = format === 'interactive' ? 'starter-inline, starter-interactive' : 'starter-document'
  const guides = `skill, artifacts, ${starter}${taste ? ', taste-' + taste : ''}`
  const styling = pt ? ' Aplique a paleta, o layout e as fontes do guia no CSS.' : ' Apply the guide’s palette, layout and fonts in CSS.'
  const check = taste ? `inspect_html (taste="${taste}")` : 'inspect_html'
  const interactive = format === 'interactive'
  const inline = pt
    ? ' Use controles nativos e CSS no chat. Reserve JavaScript para o Scena completo.'
    : ' Use native controls and CSS in chat. Reserve JavaScript for the full Scena view.'
  return pt
    ? `Use get_guide do Scena para ler ${guides}. Prepare ${interactive ? 'uma página interativa' : 'um documento'} em um único arquivo HTML.${taste ? styling : ''}${interactive ? inline : ''}\n\n${subject}\n\nValide com ${check}. Mostre o rascunho e aguarde minha aprovação antes de publicar ou compartilhar.`
    : `Use Scena’s get_guide to read ${guides}. Draft a standalone ${interactive ? 'interactive HTML page' : 'HTML document'}.${taste ? styling : ''}${interactive ? inline : ''}\n\n${subject}\n\nCheck it with ${check}. Show me the draft and wait for my approval before publishing or sharing.`
}

export function Create({ canCreateCanvas, pt, ...blank }: BlankProps & { canCreateCanvas: boolean }) {
  const [direct, setDirect] = useState(false)
  const [choice, setChoice] = useState<Format>('document')
  const [taste, setTaste] = useState<typeof tastes[number] | null>(null)
  const [brief, setBrief] = useState('')
  const [delivery, setDelivery] = useState<'ready' | 'sending' | 'attaching' | 'sent' | 'sendFailed' | 'attachFailed'>('ready')
  const [attached, setAttached] = useState('')
  const preview = useRef<HTMLTextAreaElement>(null)
  const options = formats.filter(item => item.id !== 'canvas' || canCreateCanvas)
  const format = options.find(item => item.id === choice) ?? formats[0]
  const prompt = draft(format.id, taste?.name.toLowerCase(), brief.trim(), pt)
  const capabilities = app.getHostCapabilities()
  const sending = delivery === 'sending' || delivery === 'attaching'
  const canSend = !!capabilities?.message?.text && (delivery === 'ready' || delivery === 'sending') && !attached
  const canAttach = !!capabilities?.updateModelContext?.text && delivery !== 'attachFailed'

  async function deliver(mode: 'message' | 'context') {
    if (!prompt || sending) return
    const context = mode === 'context'
    setDelivery(context ? 'attaching' : 'sending')
    try {
      const content = [{ type: 'text' as const, text: prompt }]
      if (context) {
        await app.updateModelContext({ content })
        setAttached(prompt)
        setDelivery('ready')
      } else {
        const result = await app.sendMessage({ role: 'user', content })
        setDelivery(result.isError ? 'sendFailed' : 'sent')
      }
    } catch {
      setDelivery(context ? 'attachFailed' : 'sendFailed')
    }
  }

  const planner = <>
    <label className="grid gap-1">
      <strong>{pt ? 'Descrição' : 'Brief'}</strong>
      <textarea rows={2} value={brief} disabled={sending} placeholder={pt ? format.examplePt : format.example}
        onChange={event => { setBrief(event.target.value); setDelivery('ready') }} />
    </label>
    {format.id !== 'canvas' && <div role="group" aria-label={pt ? 'Estilo' : 'Taste'}>
      <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
        <strong>{pt ? 'Estilo' : 'Taste'}</strong>
        <small>{taste
          ? `${pt ? taste.pt : taste.description} · ${taste.fonts}`
          : (pt ? 'Opcional' : 'Optional')}</small>
      </div>
      <div className="grid grid-cols-5 gap-1.5">
        {tastes.map(item => <button className="taste" key={item.name} data-taste={item.name}
          disabled={sending} aria-pressed={taste === item} title={pt ? item.pt : item.description}
          onClick={() => { setTaste(item === taste ? null : item); setDelivery('ready') }}>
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
    <div className="delivery flex flex-wrap items-center justify-end gap-2">
      {delivery === 'sendFailed' && <small role="alert">
        {pt ? 'Confira o chat antes de tentar de novo.' : 'Check the chat before trying again.'}
      </small>}
      {delivery === 'attachFailed' && <small role="alert">
        {pt ? 'O chat não confirmou o anexo.' : 'The chat did not confirm the attachment.'}
      </small>}
      {delivery === 'sent' ? <span className="flex items-center gap-1" role="status">
        <Check />{pt ? 'Enviado ao chat' : 'Sent to chat'}
      </span> : attached && attached === prompt ? <span role="status">
        {pt ? 'Prompt anexado. Escreva “Use o prompt do Scena” no chat.' : 'Prompt attached. Type “Use the Scena prompt” in chat.'}
      </span> : canSend ? <>
        <small>{pt ? 'Peça um rascunho para revisar.' : 'Request a draft for review.'}</small>
        <button className="primary" disabled={!prompt || sending} onClick={() => deliver('message')}>
          <Send />{sending ? (pt ? 'Enviando…' : 'Sending…') : (pt ? 'Enviar ao chat' : 'Send to chat')}
        </button>
      </> : canAttach ? <>
        <small>{attached
          ? (pt ? 'O chat ainda tem a versão anterior.' : 'Chat still has the previous prompt.')
          : (pt ? 'Anexe à próxima mensagem do chat.' : 'Attach to your next chat message.')}</small>
        <button className="primary" disabled={!prompt || sending} onClick={() => deliver('context')}>
          <Paperclip />{sending ? (pt ? 'Anexando…' : 'Attaching…') : (pt ? 'Anexar prompt' : 'Attach prompt')}
        </button>
      </> : <>
        <small>{pt ? 'Copie e cole no chat.' : 'Copy and paste into chat.'}</small>
        <button className="primary" disabled={!prompt || sending} onClick={() => { preview.current?.focus(); preview.current?.select() }}>
          <TextSelect />{pt ? 'Selecionar prompt' : 'Select prompt'}
        </button>
      </>}
    </div>
  </>

  return <div className="create mx-auto grid max-w-2xl gap-3" lang={pt ? 'pt-BR' : 'en'}>
    <div className="formats flex gap-1" role="group" aria-label={pt ? 'Formato' : 'Format'}>
      {options.map(({ id, name, pt: translated, icon: Icon }) =>
        <button key={id} disabled={sending || blank.busy} aria-pressed={format.id === id}
          onClick={() => { if (id !== format.id) { setChoice(id); setDelivery('ready') } }}>
          <Icon />{pt ? translated : name}
        </button>)}
    </div>
    {format.id === 'canvas' && blank.createCanvas && <div className="flex justify-end">
      <button disabled={sending || blank.busy} onClick={() => setDirect(!direct)}>
        {direct ? (pt ? 'Planejar no chat' : 'Plan in chat') : (pt ? 'Canvas em branco' : 'Blank canvas')}
      </button>
    </div>}
    {format.id === 'canvas' && direct && blank.createCanvas
      ? <BlankCanvas pt={pt} {...blank} />
      : planner}
  </div>
}
