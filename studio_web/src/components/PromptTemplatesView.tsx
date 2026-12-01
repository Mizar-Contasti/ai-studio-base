// Plantillas de un proyecto: Personajes › Plantillas, Video › Plantillas y Audio › Plantillas de voz.
// Arriba, las del proyecto (se crean, cambian y borran); abajo, las del sistema, que no se cambian: las de personaje y
// video son los prompts que de verdad usa el motor de episodios, y las de voz, un catálogo de acentos y personalidades
// para diseñar voces. Cualquiera del sistema se puede duplicar al proyecto para ajustarla.
// Las frases (lo que se dice) están en Audio › Frases y los estilos de subtítulos en Subtítulos › Plantillas.
import React, { useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronUp, Copy, CopyPlus, FileText, Info, Loader2, Mic, Pencil, Plus, Trash2 } from 'lucide-react'
import { api, type PromptTemplate } from '../api'
import { PageActions } from './ui/PageChrome'
import { Modal } from './ui/Modal'
import { EmptyState } from './ui/EmptyState'
import { Select } from './ui/Select'
import { Field, areaCls, btnOutline, btnPrimary, btnText, iconBtn, inputCls } from './ui/controls'

type Kind = 'personaje' | 'video' | 'voz'

const TEXTS: Record<Kind, { nombre: string; chip: string; vacio: string; ejemplo: string; sistema: string; prompt: string; promptHint: string }> = {
  personaje: {
    nombre: 'plantilla de personaje',
    chip: 'Personajes',
    vacio: 'Guarda prompts para crear personajes (estilo, especie, ropa, expresión) y reutilízalos.',
    ejemplo: 'Ej: digital illustration of a small robot explorer, full body, three-quarter view, soft lighting…',
    sistema: 'Lo que usa el motor de episodios al crear un personaje y al pintar las láminas. Duplica una para ajustarla a este proyecto.',
    prompt: 'Prompt',
    promptHint: 'Mejor en inglés.',
  },
  video: {
    nombre: 'plantilla de video',
    chip: 'Video',
    vacio: 'Guarda prompts de movimiento y cámara para las escenas de video (Wan 2.2) y reutilízalos.',
    ejemplo: 'Ej: gentle slow camera push-in, leaves drifting in the wind, the character blinks and turns its head…',
    sistema:
      'Así genera hoy el motor cada escena: primero la lámina (Qwen-Image) y luego el movimiento (Wan 2.2), según el tipo de escena. Lo que va entre corchetes lo rellena el motor.',
    prompt: 'Prompt',
    promptHint: 'Mejor en inglés: qué se mueve y cómo se mueve la cámara.',
  },
  voz: {
    nombre: 'plantilla de voz',
    chip: 'Voz',
    vacio: 'Guarda cómo suena una voz (acento, edad, timbre, personalidad) para diseñar voces parecidas.',
    ejemplo: 'Ej: adult man speaking Spanish with a strong Indian accent, warm voice, lively rhythm…',
    sistema: 'Acentos, criaturas y personajes listos para diseñar una voz con personalidad. Elígelas en Personajes › Voz › Diseñar con una descripción.',
    prompt: 'Cómo suena',
    promptHint: 'Mejor en inglés: acento, edad, timbre, ritmo y emoción.',
  },
}

type Draft = { id?: string; titulo: string; prompt: string; negativo: string; notas: string; idioma: 'es' | 'en'; texto: string; genero: string; categoria: string }
const empty: Draft = { titulo: '', prompt: '', negativo: '', notas: '', idioma: 'es', texto: '', genero: '', categoria: '' }
const toDraft = (p: PromptTemplate): Draft => ({
  titulo: p.titulo,
  prompt: p.prompt,
  negativo: p.negativo || '',
  notas: p.notas || '',
  idioma: p.idioma === 'en' ? 'en' : 'es',
  texto: p.texto || '',
  genero: p.genero || '',
  categoria: p.categoria || '',
})
const chip = 'inline-flex items-center rounded-full h-5 px-2 text-[10px] font-semibold whitespace-nowrap'

/** Audio › Plantillas de voz: qué modelos hacen el audio y de dónde sale el acento. */
function ComoSeGenera() {
  return (
    <div className="card p-4 flex gap-3">
      <Info className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
      <div className="space-y-1.5 text-xs text-slate-300">
        <div className="text-[13px] font-bold text-slate-100">Cómo se genera el audio</div>
        <p>
          <b className="text-slate-100">1. Diseñar la voz.</b> Qwen3-TTS 1.7B VoiceDesign crea una toma de 10–15 s a partir de «cómo suena» y del texto, en el idioma
          elegido. La toma queda en la biblioteca de voces del proyecto.
        </p>
        <p>
          <b className="text-slate-100">2. Hablar.</b> Qwen3-TTS 1.7B Base clona esa toma para decir cualquier frase, en español o en inglés, con la velocidad y el tono
          de cada personaje (Personajes › Voz). La narración de los episodios usa la voz de Video › Definición.
        </p>
        <p className="text-slate-400">
          El acento y la personalidad salen de la toma: para un indio que habla español, diseña la toma en español con acento indio. Cada diseño sale algo distinto:
          escúchalo y repítelo si no convence.
        </p>
      </div>
    </div>
  )
}

function TemplateCard({
  p,
  kind,
  abierta,
  onToggle,
  acciones,
}: {
  p: PromptTemplate
  kind: Kind
  abierta: boolean
  onToggle: () => void
  acciones: React.ReactNode
}) {
  const largo = p.prompt.length > 320 || (p.negativo || '').length > 160
  return (
    <div className="card p-4 space-y-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[13px] font-bold text-slate-100 truncate">{p.titulo}</div>
          {p.notas && <div className="text-[11px] text-slate-400 line-clamp-2">{p.notas}</div>}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">{acciones}</div>
      </div>
      {kind === 'voz' && (
        <div className="flex flex-wrap gap-1">
          {p.categoria && <span className={`${chip} bg-amber-500/12 text-amber-500`}>{p.categoria}</span>}
          <span className={`${chip} bg-white/6 text-slate-300`}>Toma en {p.idioma === 'en' ? 'inglés' : 'español'}</span>
          {p.genero && <span className={`${chip} bg-white/6 text-slate-300`}>{p.genero}</span>}
        </div>
      )}
      <p className={`text-xs text-slate-300 leading-relaxed whitespace-pre-wrap select-text ${abierta ? '' : 'line-clamp-5'}`}>{p.prompt}</p>
      {p.negativo && <p className={`text-[11px] text-rose-300/80 select-text ${abierta ? '' : 'line-clamp-2'}`}>Negativo: {p.negativo}</p>}
      {kind === 'voz' && p.texto && <p className={`text-[11px] text-slate-400 italic select-text ${abierta ? '' : 'line-clamp-2'}`}>«{p.texto}»</p>}
      {largo && (
        <button className="text-[11px] font-semibold text-amber-500 hover:text-amber-400 inline-flex items-center gap-1 cursor-pointer" onClick={onToggle}>
          {abierta ? (
            <>
              <ChevronUp className="w-3 h-3" /> Ver menos
            </>
          ) : (
            <>
              <ChevronDown className="w-3 h-3" /> Ver todo
            </>
          )}
        </button>
      )}
    </div>
  )
}

export function PromptTemplatesView({ projectId, kind, onNotify, onError }: { projectId: string; kind: Kind; onNotify: (m: string) => void; onError: (e: unknown) => void }) {
  const [items, setItems] = useState<PromptTemplate[] | null>(null)
  const [sistema, setSistema] = useState<PromptTemplate[]>([])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [working, setWorking] = useState<string | null>(null)
  const [confirmDel, setConfirmDel] = useState<string | null>(null)
  const [abiertas, setAbiertas] = useState<Record<string, boolean>>({})
  const [categoria, setCategoria] = useState('')
  const t = TEXTS[kind]

  const load = useCallback(async () => {
    try {
      const r = await api.listTemplates(projectId, kind)
      setItems(r.plantillas)
      setSistema(r.sistema || [])
    } catch (e) {
      onError(e)
    }
  }, [projectId, kind, onError])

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

  const save = () =>
    run('save', async () => {
      if (!draft) return
      const body = {
        titulo: draft.titulo,
        prompt: draft.prompt,
        negativo: draft.negativo,
        notas: draft.notas,
        ...(kind === 'voz' ? { idioma: draft.idioma, texto: draft.texto, genero: draft.genero, categoria: draft.categoria } : {}),
      }
      if (draft.id) {
        const r = await api.updateTemplate(projectId, kind, draft.id, body)
        setItems((xs) => (xs || []).map((x) => (x.id === r.plantilla.id ? r.plantilla : x)))
      } else {
        const r = await api.createTemplate(projectId, kind, body)
        setItems((xs) => [r.plantilla, ...(xs || [])])
      }
      setDraft(null)
    })

  const remove = (p: PromptTemplate) =>
    run(`del:${p.id}`, async () => {
      await api.deleteTemplate(projectId, kind, p.id)
      setItems((xs) => (xs || []).filter((x) => x.id !== p.id))
      setConfirmDel(null)
    })

  const copy = (p: PromptTemplate) => {
    navigator.clipboard.writeText(p.prompt).then(
      () => onNotify(`Prompt de «${p.titulo}» copiado`),
      () => onNotify('No se pudo copiar al portapapeles'),
    )
  }

  const toggle = (id: string) => setAbiertas((a) => ({ ...a, [id]: !a[id] }))

  if (!items)
    return (
      <div className="p-12 text-center text-slate-400">
        <Loader2 className="w-6 h-6 animate-spin mx-auto" />
      </div>
    )

  const categorias = Array.from(new Set(sistema.map((s) => s.categoria).filter(Boolean))) as string[]
  const sistemaVisible = categoria ? sistema.filter((s) => s.categoria === categoria) : sistema
  const copiarBtn = (p: PromptTemplate) => (
    <button className={iconBtn} title="Copiar el prompt" aria-label="Copiar el prompt" onClick={() => copy(p)}>
      <Copy className="w-3.5 h-3.5" />
    </button>
  )

  return (
    <div className="space-y-6">
      <PageActions>
        <button className={btnPrimary} onClick={() => setDraft({ ...empty })}>
          <Plus className="w-4 h-4" /> Nueva plantilla
        </button>
      </PageActions>

      <Modal
        open={Boolean(draft)}
        onClose={() => setDraft(null)}
        shape="hero"
        icon={kind === 'voz' ? <Mic /> : <FileText />}
        title={draft?.id ? 'Editar plantilla' : `Nueva ${t.nombre}`}
        description={kind === 'voz' ? 'Cómo suena una voz, para diseñar voces de este proyecto.' : 'Un prompt guardado para reutilizarlo en este proyecto.'}
        chip={t.chip}
        footer={
          <>
            <button className={btnText} onClick={() => setDraft(null)}>
              Cancelar
            </button>
            <button className={btnPrimary} disabled={!!working || !draft?.titulo.trim() || !draft?.prompt.trim()} onClick={save}>
              {working === 'save' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} {draft?.id ? 'Guardar' : 'Crear plantilla'}
            </button>
          </>
        }
      >
        {draft && (
          <div className="space-y-5">
            <Field label="Título" required>
              <input autoFocus className={inputCls} value={draft.titulo} onChange={(e) => setDraft({ ...draft, titulo: e.target.value })} />
            </Field>
            <Field label={t.prompt} required hint={t.promptHint}>
              <textarea rows={5} className={areaCls} placeholder={t.ejemplo} value={draft.prompt} onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} />
            </Field>
            {kind === 'voz' ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <Field label="Idioma de la toma">
                    <Select
                      value={draft.idioma}
                      onChange={(v) => setDraft({ ...draft, idioma: v as 'es' | 'en' })}
                      options={[
                        { value: 'es', label: 'Español' },
                        { value: 'en', label: 'Inglés' },
                      ]}
                      ariaLabel="Idioma de la toma"
                    />
                  </Field>
                  <Field label="Género (opcional)">
                    <input className={inputCls} value={draft.genero} onChange={(e) => setDraft({ ...draft, genero: e.target.value })} placeholder="hombre, mujer…" />
                  </Field>
                  <Field label="Categoría (opcional)">
                    <input className={inputCls} value={draft.categoria} onChange={(e) => setDraft({ ...draft, categoria: e.target.value })} placeholder="Acentos, Criaturas…" />
                  </Field>
                </div>
                <Field label="Lo que dice la toma (10–15 s, opcional)" hint="Si lo dejas vacío, al diseñar se escribe el del personaje.">
                  <textarea rows={2} className={areaCls} value={draft.texto} onChange={(e) => setDraft({ ...draft, texto: e.target.value })} />
                </Field>
              </>
            ) : (
              <Field label="Prompt negativo (opcional)">
                <textarea rows={2} className={areaCls} value={draft.negativo} onChange={(e) => setDraft({ ...draft, negativo: e.target.value })} />
              </Field>
            )}
            <Field label="Notas (opcional)">
              <input className={inputCls} value={draft.notas} onChange={(e) => setDraft({ ...draft, notas: e.target.value })} />
            </Field>
          </div>
        )}
      </Modal>

      {kind === 'voz' && <ComoSeGenera />}

      <section className="space-y-3">
        <div className="flex items-baseline gap-2">
          <h3 className="text-[13px] font-bold text-slate-100">Del proyecto</h3>
          <span className="text-[11px] text-slate-500 tabular-nums">{items.length}</span>
        </div>
        {items.length === 0 ? (
          sistema.length ? (
            <EmptyState variant="simple" text={`${t.vacio} También puedes duplicar una del sistema y ajustarla.`} />
          ) : (
            <EmptyState
              icon={<FileText />}
              title="Aún no hay plantillas"
              text={t.vacio}
              action={
                <button className={btnOutline} onClick={() => setDraft({ ...empty })}>
                  <Plus className="w-4 h-4" /> Crear la primera plantilla
                </button>
              }
            />
          )
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {items.map((p) => (
              <TemplateCard
                key={p.id}
                p={p}
                kind={kind}
                abierta={Boolean(abiertas[p.id])}
                onToggle={() => toggle(p.id)}
                acciones={
                  <>
                    {copiarBtn(p)}
                    <button className={iconBtn} title="Editar" aria-label="Editar" onClick={() => setDraft({ ...toDraft(p), id: p.id })}>
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    {confirmDel === p.id ? (
                      <button className="h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer" disabled={!!working} onClick={() => remove(p)}>
                        ¿Borrar?
                      </button>
                    ) : (
                      <button className={`${iconBtn} hover:!text-rose-400`} title="Borrar" aria-label="Borrar" onClick={() => setConfirmDel(p.id)}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </>
                }
              />
            ))}
          </div>
        )}
      </section>

      {sistema.length > 0 && (
        <section className="space-y-3">
          <div className="space-y-1">
            <div className="flex items-baseline gap-2">
              <h3 className="text-[13px] font-bold text-slate-100">Del sistema</h3>
              <span className="text-[11px] text-slate-500 tabular-nums">{sistema.length}</span>
            </div>
            <p className="text-xs text-slate-400">{t.sistema}</p>
          </div>
          {categorias.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {['', ...categorias].map((c) => (
                <button
                  key={c || 'todas'}
                  onClick={() => setCategoria(c)}
                  className={`px-2.5 py-1 rounded-lg border text-xs transition cursor-pointer ${
                    categoria === c ? 'bg-amber-500/15 border-amber-500/50 text-amber-500' : 'bg-white/5 hover:bg-white/10 border-white/14 text-slate-200'
                  }`}
                >
                  {c || 'Todas'}
                </button>
              ))}
            </div>
          )}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {sistemaVisible.map((p) => (
              <TemplateCard
                key={p.id}
                p={p}
                kind={kind}
                abierta={Boolean(abiertas[p.id])}
                onToggle={() => toggle(p.id)}
                acciones={
                  <>
                    {copiarBtn(p)}
                    <button
                      className={iconBtn}
                      title="Duplicar al proyecto para ajustarla"
                      aria-label="Duplicar al proyecto"
                      onClick={() => setDraft({ ...toDraft(p), titulo: `${p.titulo} (copia)`, notas: '' })}
                    >
                      <CopyPlus className="w-3.5 h-3.5" />
                    </button>
                  </>
                }
              />
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
