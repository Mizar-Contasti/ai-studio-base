// Audio › Plantillas: plantillas de texto (qué se dice y en qué idioma). Para generarla solo se elige quién la dice:
// un personaje con voz o una voz del proyecto. Lo generado va a Audio › Biblioteca.
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Loader2, MessageSquareText, Pencil, Play, Plus, Trash2 } from 'lucide-react'
import { api, type CastCharacter, type Phrase, type VoiceClip, type VoiceItem } from '../api'
import { PageActions } from './ui/PageChrome'
import { Modal } from './ui/Modal'
import { Select } from './ui/Select'
import { EmptyState } from './ui/EmptyState'
import { Field, areaCls, btnOutline, btnPrimary, btnText, iconBtn, inputCls } from './ui/controls'

type Draft = { id?: string; texto: string; idioma: 'es' | 'en'; titulo: string }

export function FrasesView({ projectId, onNotify, onError, onOpenBiblioteca }: { projectId: string; onNotify: (m: string) => void; onError: (e: unknown) => void; onOpenBiblioteca: () => void }) {
  const [phrases, setPhrases] = useState<Phrase[] | null>(null)
  const [cast, setCast] = useState<CastCharacter[]>([])
  const [voices, setVoices] = useState<VoiceItem[]>([])
  const [clips, setClips] = useState<VoiceClip[]>([])
  const [quien, setQuien] = useState<Record<string, string>>({})
  const [working, setWorking] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [confirmDel, setConfirmDel] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [p, c, cl] = await Promise.all([api.listPhrases(projectId), api.getCast(projectId).catch(() => null), api.listClips(projectId).catch(() => null)])
      setPhrases(p.frases)
      if (c) {
        setCast(c.personajes)
        setVoices(c.voces)
      }
      if (cl) setClips(cl.clips)
    } catch (e) {
      onError(e)
    }
  }, [projectId, onError])

  useEffect(() => {
    load()
  }, [load])

  const run = async (key: string, fn: () => Promise<void>) => {
    setWorking(key)
    try {
      await fn()
    } catch (e) {
      onError(e)
    } finally {
      setWorking(null)
    }
  }

  // Quién puede decirla: personajes con voz y voces del proyecto que no son de ningún personaje
  const options = useMemo(() => {
    const usadas = new Set(cast.map((c) => c.voz))
    return [
      ...cast
        .filter((c) => c.voz_existe)
        .map((c) => ({ value: `p:${c.slug}`, label: `${c.nombre}${c.aprobada ? ' ✓' : ''}`, hint: c.voz_nombre, group: 'Personajes' })),
      ...voices.filter((v) => !usadas.has(v.slug)).map((v) => ({ value: `v:${v.slug}`, label: v.nombre, hint: v.genero, group: 'Voces sin personaje' })),
    ]
  }, [cast, voices])

  const savePhrase = () =>
    run('save', async () => {
      if (!draft || !draft.texto.trim()) return
      const body = { texto: draft.texto, idioma: draft.idioma, titulo: draft.titulo }
      if (draft.id) {
        const r = await api.updatePhrase(projectId, draft.id, body)
        setPhrases((ps) => (ps || []).map((p) => (p.id === r.frase.id ? r.frase : p)))
      } else {
        const r = await api.createPhrase(projectId, body)
        setPhrases((ps) => [r.frase, ...(ps || [])])
      }
      setDraft(null)
    })

  const generate = (f: Phrase) =>
    run(`gen:${f.id}`, async () => {
      const q = quien[f.id]
      if (!q) return
      const who = q.startsWith('p:') ? { personaje: q.slice(2) } : { voz: q.slice(2) }
      const r = await api.makeClip(projectId, { texto: f.texto, idioma: f.idioma, titulo: f.titulo || f.texto.slice(0, 40), frase: f.id, ...who })
      setClips((cs) => [r.clip, ...cs])
      onNotify(`Lista: «${r.clip.titulo}» con ${r.clip.personaje || r.clip.voz_nombre} (${r.clip.duracion}s). También está en Audio › Biblioteca.`)
    })

  const remove = (f: Phrase) =>
    run(`del:${f.id}`, async () => {
      await api.deletePhrase(projectId, f.id)
      setPhrases((ps) => (ps || []).filter((p) => p.id !== f.id))
      setConfirmDel(null)
    })

  if (!phrases)
    return (
      <div className="p-12 text-center text-slate-400">
        <Loader2 className="w-6 h-6 animate-spin mx-auto" />
      </div>
    )

  return (
    <>
      <PageActions>
        <button className={btnPrimary} onClick={() => setDraft({ texto: '', idioma: 'es', titulo: '' })}>
          <Plus className="w-4 h-4" /> Nueva plantilla
        </button>
      </PageActions>

      <Modal
        open={Boolean(draft)}
        onClose={() => setDraft(null)}
        shape="hero"
        icon={<MessageSquareText />}
        title={draft?.id ? 'Editar plantilla de audio' : 'Nueva plantilla de audio'}
        description="Lo que se dice y en qué idioma. Luego eliges qué personaje la dice."
        chip="Audio"
        footer={
          <>
            <button className={btnText} onClick={() => setDraft(null)}>
              Cancelar
            </button>
            <button className={btnPrimary} disabled={!!working || !draft?.texto.trim()} onClick={savePhrase}>
              {working === 'save' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} {draft?.id ? 'Guardar' : 'Crear plantilla'}
            </button>
          </>
        }
      >
        {draft && (
          <div className="space-y-5">
            <Field label="Texto" required>
              <textarea autoFocus rows={4} className={areaCls} value={draft.texto} onChange={(e) => setDraft({ ...draft, texto: e.target.value })} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Idioma">
                <Select
                  ariaLabel="Idioma"
                  value={draft.idioma}
                  onChange={(v) => setDraft({ ...draft, idioma: v as 'es' | 'en' })}
                  options={[
                    { value: 'es', label: 'Español' },
                    { value: 'en', label: 'Inglés' },
                  ]}
                />
              </Field>
              <Field label="Título (opcional)">
                <input className={inputCls} value={draft.titulo} onChange={(e) => setDraft({ ...draft, titulo: e.target.value })} placeholder="Ej. intro_capitulo_2" />
              </Field>
            </div>
          </div>
        )}
      </Modal>

      {phrases.length === 0 ? (
        <EmptyState
          icon={<MessageSquareText />}
          title="Aún no hay plantillas de audio"
          text="Escribe lo que se dice y en qué idioma. Luego eliges qué personaje la dice y se genera el audio."
          action={
            <button className={btnOutline} onClick={() => setDraft({ texto: '', idioma: 'es', titulo: '' })}>
              <Plus className="w-4 h-4" /> Crear la primera plantilla
            </button>
          }
        />
      ) : (
        <div className="space-y-3">
          {options.length === 0 && (
            <EmptyState variant="simple" text="Para generar, este proyecto necesita al menos un personaje con voz (Personajes)." />
          )}
          {phrases.map((f) => {
            const mine = clips.filter((c) => c.frase === f.id).slice(0, 3)
            return (
              <div key={f.id} className="card p-4 space-y-3">
                <div className="flex flex-wrap items-start gap-3">
                  <div className="flex-1 min-w-[240px]">
                    <div className="flex items-center gap-2">
                      <span className="px-2 h-5 inline-flex items-center rounded-full border border-amber-500/70 text-amber-500 text-[10px] font-bold">{f.idioma.toUpperCase()}</span>
                      {f.titulo && <span className="text-[13px] font-semibold text-slate-100 truncate">{f.titulo}</span>}
                    </div>
                    <p className="mt-1.5 text-sm text-slate-200 whitespace-pre-wrap line-clamp-3">{f.texto}</p>
                  </div>
                  <div className="flex items-center gap-2 w-full sm:w-auto">
                    <div className="w-full sm:w-60">
                      <Select size="sm" ariaLabel="Quién la dice" placeholder="¿Quién la dice?" value={quien[f.id] || ''} onChange={(v) => setQuien({ ...quien, [f.id]: v })} options={options} />
                    </div>
                    <button className={btnPrimary} disabled={!!working || !quien[f.id]} onClick={() => generate(f)} title="Generar el audio">
                      {working === `gen:${f.id}` ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />} Generar
                    </button>
                    <button className={iconBtn} title="Editar" aria-label="Editar la frase" onClick={() => setDraft({ id: f.id, texto: f.texto, idioma: f.idioma, titulo: f.titulo })}>
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    {confirmDel === f.id ? (
                      <button className="h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer" disabled={!!working} onClick={() => remove(f)}>
                        ¿Borrar?
                      </button>
                    ) : (
                      <button className={`${iconBtn} hover:!text-rose-400`} title="Borrar" aria-label="Borrar la frase" onClick={() => setConfirmDel(f.id)}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
                {mine.length > 0 && (
                  <div className="pt-2 border-t border-white/6 space-y-1.5">
                    {mine.map((c) => (
                      <div key={c.archivo} className="grid grid-cols-1 md:grid-cols-[10rem_1fr_9rem] gap-2 items-center text-xs">
                        <span className="text-slate-300 truncate">{c.personaje || c.voz_nombre}</span>
                        {c.url && <audio controls preload="none" src={c.url} className="w-full h-8" />}
                        <span className="text-slate-500 tabular-nums">
                          {c.duracion}s · {c.creado.slice(5, 16)}
                        </span>
                      </div>
                    ))}
                    {clips.filter((c) => c.frase === f.id).length > 3 && (
                      <button className="text-[11px] text-amber-500 hover:underline cursor-pointer" onClick={onOpenBiblioteca}>
                        Ver todas en la Biblioteca
                      </button>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
