// Director IA. Dos formas:
//   página completa (Estudio › Director IA), dentro de una tarjeta;
//   consola acoplada a la derecha (compact), que se abre con el botón de chat flotante.
import React, { useEffect, useRef, useState } from 'react'
import { Bot, Loader2, MessageSquare, Send, User } from 'lucide-react'
import type { ChatMessage } from '../api'

interface Props {
  messages: ChatMessage[]
  onSend: (msg: string) => Promise<void>
  sending: boolean
  /** Consola acoplada: sin tarjeta, ocupa todo el alto disponible. */
  compact?: boolean
}

const QUICK_PROMPTS = ['¿Qué episodio toca producir ahora?', 'Haz el episodio 3', 'Muestra el estado actual del estudio', 'Detén la cola actual']

export const DirectorChatView: React.FC<Props> = ({ messages, onSend, sending, compact }) => {
  const [text, setText] = useState('')
  const endRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages])

  const submit = async (val?: string) => {
    const m = (val ?? text).trim()
    if (!m || sending) return
    setText('')
    await onSend(m)
  }

  return (
    <div className={compact ? 'flex flex-col h-full min-h-0' : 'card flex flex-col h-[calc(100vh-10rem)] min-h-[420px] overflow-hidden'}>
      {/* Mensajes */}
      <div className={`flex-1 min-h-0 overflow-y-auto space-y-4 ${compact ? 'p-3' : 'p-5'}`}>
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center gap-2 text-slate-400 py-10">
            <span className="w-14 h-14 rounded-full bg-white/5 inline-flex items-center justify-center">
              <MessageSquare className="w-7 h-7" />
            </span>
            <div className="text-xs max-w-[280px]">Pregúntale qué episodio toca o pídele producir, corregir o aprobar un episodio.</div>
          </div>
        ) : (
          messages.map((m, i) => {
            const isUser = m.role === 'user'
            return (
              <div key={i} className={`flex items-start gap-2.5 ${isUser ? 'justify-end' : 'justify-start'}`}>
                {!isUser && (
                  <div className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
                    <Bot className="w-4 h-4 text-amber-400" />
                  </div>
                )}
                <div
                  className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 leading-relaxed whitespace-pre-wrap ${compact ? 'text-xs' : 'text-sm'} ${
                    isUser ? 'bg-amber-500 text-slate-950 font-medium rounded-tr-sm' : 'bg-elevated text-slate-100 border border-slate-800 rounded-tl-sm'
                  }`}
                >
                  {m.text}
                </div>
                {isUser && !compact && (
                  <div className="w-7 h-7 rounded-lg bg-white/5 border border-white/14 flex items-center justify-center shrink-0">
                    <User className="w-4 h-4 text-slate-300" />
                  </div>
                )}
              </div>
            )
          })
        )}
        <div ref={endRef} />
      </div>

      {/* Órdenes rápidas */}
      <div className={`border-t border-slate-800/60 flex flex-wrap gap-1.5 bg-sunken ${compact ? 'px-3 py-2' : 'px-5 py-2.5'}`}>
        {QUICK_PROMPTS.map((qp) => (
          <button
            key={qp}
            onClick={() => submit(qp)}
            disabled={sending}
            className="text-[11px] px-2.5 h-7 rounded-full bg-white/5 hover:bg-white/10 text-slate-300 border border-white/14 transition cursor-pointer disabled:opacity-40"
          >
            {qp}
          </button>
        ))}
      </div>

      {/* Entrada */}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
        className={`border-t border-slate-800 flex items-center gap-2 bg-sunken ${compact ? 'p-2.5' : 'p-4'}`}
      >
        <input
          type="text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={compact ? 'Escribe una orden…' : 'Escribe una orden natural (ej. «haz el episodio 3» o «corrige la escena 16 del 3: solo un personaje»)…'}
          aria-label="Orden para el Director IA"
          className={`flex-1 min-w-0 bg-panel border field px-3.5 text-slate-100 placeholder:text-slate-500 ${compact ? 'h-9 text-xs' : 'h-11 text-sm'}`}
        />
        <button
          type="submit"
          disabled={sending || !text.trim()}
          aria-label="Enviar"
          className={`shrink-0 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold inline-flex items-center justify-center gap-2 transition cursor-pointer disabled:bg-white/12 disabled:text-white/30 ${
            compact ? 'w-9 h-9' : 'h-11 px-5 text-sm'
          }`}
        >
          {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          {!compact && 'Enviar'}
        </button>
      </form>
    </div>
  )
}
