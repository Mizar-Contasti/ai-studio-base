// Subtítulos: cómo se queman los subtítulos en los videos de ESTE proyecto (<local_dir>\subtitulos.json).
//   Estilo:     formulario a la izquierda y vista previa 9:16 a la derecha (aproximada: el video final lo pinta libass).
//   Plantillas: estilos listos del sistema y los guardados en el proyecto; «Usar este estilo» lo carga en Estilo.
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { BookmarkPlus, Captions, LayoutTemplate, Loader2, RotateCcw, Save, Trash2 } from 'lucide-react'
import { api, type PromptTemplate, type SubtitleStyle } from '../api'
import { PageActions, PageTabs } from './ui/PageChrome'
import { Modal } from './ui/Modal'
import { Field, SwitchRow, btnGhost, btnOutline, btnPrimary, btnText, iconBtn, inputCls } from './ui/controls'
import { Select } from './ui/Select'

const SAMPLE = 'Esta es una línea de ejemplo para ver cómo quedan los subtítulos sobre el video.'

/** Mismo corte que el motor: líneas de max_caracteres, bloques de max_lineas. */
function wrap(text: string, maxChars: number, maxLines: number): string[][] {
  const lines: string[] = []
  let cur = ''
  for (const w of text.trim().split(/\s+/)) {
    const cand = cur ? `${cur} ${w}` : w
    if (cand.length <= maxChars) cur = cand
    else {
      if (cur) lines.push(cur)
      cur = w
    }
  }
  if (cur) lines.push(cur)
  const blocks: string[][] = []
  for (let i = 0; i < lines.length; i += maxLines) blocks.push(lines.slice(i, i + maxLines))
  return blocks.length ? blocks : [[text]]
}

function Range({ label, value, min, max, step = 1, unit = '', onChange }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (v: number) => void }) {
  return (
    <label className="block">
      <span className="flex items-center justify-between text-[11px] font-semibold text-slate-400">
        {label}
        <span className="tabular-nums text-amber-500">
          {value}
          {unit}
        </span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-amber-500" />
    </label>
  )
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <Field label={label}>
      <div className="flex items-center gap-2">
        <input type="color" value={value} onChange={(e) => onChange(e.target.value.toUpperCase())} aria-label={label} className="w-10 h-10 shrink-0 rounded-lg bg-transparent border border-white/12 cursor-pointer" />
        <input
          className={inputCls}
          value={value}
          onChange={(e) => {
            const v = e.target.value.trim()
            if (/^#[0-9A-Fa-f]{0,6}$/.test(v)) onChange(v.toUpperCase())
          }}
        />
      </div>
    </Field>
  )
}

/** Marco 9:16 con el subtítulo pintado como en el video (1080×1920 a escala k). */
function SubtitlePreview({ style, lines, k, className = '' }: { style: SubtitleStyle; lines: string[]; k: number; className?: string }) {
  return (
    <div
      className={`relative overflow-hidden border border-white/10 ${className}`}
      style={{ width: 1080 * k, height: 1920 * k, background: 'linear-gradient(160deg, #6b8f71 0%, #c9b27c 45%, #8a5a3b 100%)' }}
      aria-label="Vista previa del subtítulo"
    >
      <div className="absolute inset-0 bg-black/10" />
      <div
        className="absolute text-center"
        style={{
          left: 80 * k,
          right: 80 * k,
          bottom: style.margen * k,
          fontFamily: `'${style.fuente}', sans-serif`,
          fontSize: style.tamano * k,
          fontWeight: style.negrita ? 700 : 400,
          lineHeight: 1.15,
          color: style.color,
          WebkitTextStroke: `${style.grosor * 2 * k}px ${style.contorno}`,
          paintOrder: 'stroke fill',
          textShadow: style.sombra > 0 ? `${style.sombra * k}px ${style.sombra * k}px 0 rgba(0,0,0,0.6)` : 'none',
        }}
      >
        {lines.map((l, i) => (
          <div key={i}>{l}</div>
        ))}
      </div>
    </div>
  )
}

export function SubtitlesView({
  projectId,
  tab,
  onTabChange,
  onNotify,
  onError,
}: {
  projectId: string
  tab?: string
  onTabChange: (t: string) => void
  onNotify: (m: string) => void
  onError: (e: unknown) => void
}) {
  const seccion = tab === 'plantillas' ? 'plantillas' : 'estilo'
  const [style, setStyle] = useState<SubtitleStyle | null>(null)
  const [saved, setSaved] = useState<SubtitleStyle | null>(null)
  const [defaults, setDefaults] = useState<SubtitleStyle | null>(null)
  const [fonts, setFonts] = useState<string[]>([])
  const [sample, setSample] = useState(SAMPLE)
  const [saving, setSaving] = useState(false)
  const [plantillas, setPlantillas] = useState<PromptTemplate[] | null>(null)
  const [sistema, setSistema] = useState<PromptTemplate[]>([])
  const [nombre, setNombre] = useState<string | null>(null)
  const [guardando, setGuardando] = useState(false)
  const [borrar, setBorrar] = useState<string | null>(null)

  useEffect(() => {
    api
      .getSubtitleStyle(projectId)
      .then((r) => {
        setStyle(r.estilo)
        setSaved(r.estilo)
        setDefaults(r.por_defecto)
        setFonts(r.fuentes)
      })
      .catch(onError)
  }, [projectId, onError])

  const loadPlantillas = useCallback(async () => {
    try {
      const r = await api.listTemplates(projectId, 'subtitulos')
      setPlantillas(r.plantillas)
      setSistema(r.sistema || [])
    } catch (e) {
      onError(e)
    }
  }, [projectId, onError])

  useEffect(() => {
    loadPlantillas()
  }, [loadPlantillas])

  const set = <K extends keyof SubtitleStyle>(k: K, v: SubtitleStyle[K]) => setStyle((s) => (s ? { ...s, [k]: v } : s))
  const dirty = JSON.stringify(style) !== JSON.stringify(saved)
  const blocks = useMemo(() => (style ? wrap(sample || SAMPLE, style.max_caracteres, style.max_lineas) : []), [sample, style])

  const save = async () => {
    if (!style) return
    setSaving(true)
    try {
      const r = await api.saveSubtitleStyle(projectId, style)
      setStyle(r.estilo)
      setSaved(r.estilo)
      onNotify('Estilo de subtítulos guardado: se usará en los próximos episodios que se monten')
    } catch (e) {
      onError(e)
    } finally {
      setSaving(false)
    }
  }

  const usar = (p: PromptTemplate) => {
    if (!p.estilo) return
    setStyle({ ...p.estilo })
    onTabChange('')
    onNotify(`Estilo «${p.titulo}» cargado: revísalo y pulsa Guardar cambios`)
  }

  const guardarPlantilla = async () => {
    if (!style || !nombre?.trim()) return
    setGuardando(true)
    try {
      const r = await api.createTemplate(projectId, 'subtitulos', { titulo: nombre.trim(), estilo: style })
      setPlantillas((xs) => [r.plantilla, ...(xs || [])])
      setNombre(null)
      onNotify(`Plantilla «${r.plantilla.titulo}» guardada en Subtítulos › Plantillas`)
    } catch (e) {
      onError(e)
    } finally {
      setGuardando(false)
    }
  }

  const borrarPlantilla = async (p: PromptTemplate) => {
    try {
      await api.deleteTemplate(projectId, 'subtitulos', p.id)
      setPlantillas((xs) => (xs || []).filter((x) => x.id !== p.id))
      setBorrar(null)
    } catch (e) {
      onError(e)
    }
  }

  const tarjeta = (p: PromptTemplate, propia: boolean) =>
    p.estilo && (
      <div key={p.id} className="card p-3 flex gap-3" data-active={JSON.stringify(p.estilo) === JSON.stringify(saved) || undefined}>
        <SubtitlePreview style={p.estilo} lines={wrap(SAMPLE, p.estilo.max_caracteres, p.estilo.max_lineas)[0]} k={0.1} className="rounded-lg shrink-0" />
        <div className="min-w-0 flex-1 flex flex-col gap-1.5">
          <div className="flex items-start justify-between gap-2">
            <div className="text-[13px] font-bold text-slate-100 truncate">{p.titulo}</div>
            {propia &&
              (borrar === p.id ? (
                <button className="h-7 px-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold cursor-pointer shrink-0" onClick={() => borrarPlantilla(p)}>
                  ¿Borrar?
                </button>
              ) : (
                <button className={`${iconBtn} hover:!text-rose-400 shrink-0`} title="Borrar" aria-label="Borrar" onClick={() => setBorrar(p.id)}>
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              ))}
          </div>
          {p.notas && <p className="text-[11px] text-slate-400 line-clamp-2">{p.notas}</p>}
          <p className="text-[11px] text-slate-500 tabular-nums">
            {p.estilo.fuente} · {p.estilo.tamano} px · {p.estilo.max_lineas} {p.estilo.max_lineas === 1 ? 'línea' : 'líneas'} de {p.estilo.max_caracteres}
          </p>
          {JSON.stringify(p.estilo) === JSON.stringify(saved) && <p className="text-[11px] font-semibold text-amber-500">Es el estilo actual del proyecto</p>}
          <div className="mt-auto">
            <button className={btnOutline} onClick={() => usar(p)}>
              Usar este estilo
            </button>
          </div>
        </div>
      </div>
    )

  // Vista previa: el video mide 1080×1920; el marco, 270×480 (escala 1/4)
  const k = 0.25
  return (
    <>
      <PageTabs
        label="Subtítulos"
        active={seccion}
        onChange={(t) => onTabChange(t === 'estilo' ? '' : t)}
        tabs={[
          { key: 'estilo', label: 'Estilo', icon: <Captions /> },
          { key: 'plantillas', label: 'Plantillas', icon: <LayoutTemplate />, badge: plantillas ? plantillas.length + sistema.length : undefined },
        ]}
      />
      <PageActions>
        {seccion === 'estilo' && (
          <>
            <button className={btnGhost} disabled={!defaults} onClick={() => defaults && setStyle({ ...defaults })} title="Volver al estilo de siempre (no se guarda hasta pulsar Guardar)">
              <RotateCcw className="w-3.5 h-3.5" /> Restablecer
            </button>
            <button className={btnGhost} disabled={!style} onClick={() => setNombre('')} title="Guardar este estilo con un nombre para reutilizarlo">
              <BookmarkPlus className="w-3.5 h-3.5" /> Guardar como plantilla
            </button>
            <button className={btnPrimary} disabled={!dirty || saving} onClick={save}>
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Guardar cambios
            </button>
          </>
        )}
      </PageActions>

      <Modal
        open={nombre !== null}
        onClose={() => setNombre(null)}
        shape="sheet"
        icon={<BookmarkPlus />}
        title="Guardar como plantilla"
        description="El estilo que tienes en pantalla, con un nombre, en Subtítulos › Plantillas de este proyecto."
        footer={
          <>
            <button className={btnText} onClick={() => setNombre(null)}>
              Cancelar
            </button>
            <button className={btnPrimary} disabled={!nombre?.trim() || guardando} onClick={guardarPlantilla}>
              {guardando ? <Loader2 className="w-4 h-4 animate-spin" /> : <BookmarkPlus className="w-4 h-4" />} Guardar plantilla
            </button>
          </>
        }
      >
        <Field label="Nombre" required>
          <input
            autoFocus
            className={inputCls}
            value={nombre || ''}
            onChange={(e) => setNombre(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && guardarPlantilla()}
            placeholder="Ej: Amarillo grande para Shorts"
          />
        </Field>
      </Modal>

      {seccion === 'plantillas' ? (
        !plantillas ? (
          <div className="p-12 text-center text-slate-400">
            <Loader2 className="w-6 h-6 animate-spin mx-auto" />
          </div>
        ) : (
          <div className="space-y-6">
            <section className="space-y-3">
              <div className="flex items-baseline gap-2">
                <h3 className="text-[13px] font-bold text-slate-100">Del proyecto</h3>
                <span className="text-[11px] text-slate-500 tabular-nums">{plantillas.length}</span>
              </div>
              {plantillas.length === 0 ? (
                <p className="text-xs text-slate-400">Aún no hay plantillas propias: ajusta un estilo en Estilo y pulsa «Guardar como plantilla».</p>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-3">{plantillas.map((p) => tarjeta(p, true))}</div>
              )}
            </section>
            <section className="space-y-3">
              <div className="flex items-baseline gap-2">
                <h3 className="text-[13px] font-bold text-slate-100">Del sistema</h3>
                <span className="text-[11px] text-slate-500 tabular-nums">{sistema.length}</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-3">{sistema.map((p) => tarjeta(p, false))}</div>
            </section>
          </div>
        )
      ) : !style ? (
        <div className="p-12 text-center text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mx-auto" />
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px] gap-6 items-start">
          <div className="card p-6 space-y-6">
            <p className="text-xs text-slate-400">
              Cómo se queman los subtítulos en los videos de este proyecto. Se aplica a los próximos episodios que se monten; los ya montados no cambian. Tienes estilos
              listos en la pestaña Plantillas.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-5 gap-y-5">
              <Field label="Fuente">
                <Select value={style.fuente} onChange={(v) => set('fuente', v)} options={fonts.map((f) => ({ value: f, label: f }))} ariaLabel="Fuente" />
              </Field>
              <Field label="Líneas por subtítulo">
                <Select
                  value={String(style.max_lineas)}
                  onChange={(v) => set('max_lineas', Number(v))}
                  ariaLabel="Líneas por subtítulo"
                  options={[
                    { value: '1', label: '1 línea' },
                    { value: '2', label: '2 líneas' },
                    { value: '3', label: '3 líneas' },
                  ]}
                />
              </Field>
              <ColorField label="Color del texto" value={style.color} onChange={(v) => set('color', v)} />
              <ColorField label="Color del contorno" value={style.contorno} onChange={(v) => set('contorno', v)} />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-5 gap-y-4">
              <Range label="Tamaño" value={style.tamano} min={24} max={110} onChange={(v) => set('tamano', v)} />
              <Range label="Caracteres por línea" value={style.max_caracteres} min={16} max={60} onChange={(v) => set('max_caracteres', v)} />
              <Range label="Grosor del contorno" value={style.grosor} min={0} max={10} step={0.5} onChange={(v) => set('grosor', v)} />
              <Range label="Sombra" value={style.sombra} min={0} max={8} step={0.5} onChange={(v) => set('sombra', v)} />
              <Range label="Altura desde abajo" value={style.margen} min={0} max={900} step={10} unit=" px" onChange={(v) => set('margen', v)} />
            </div>
            <SwitchRow title="Negrita" description="Letra gruesa, más legible sobre imágenes con mucho detalle." checked={style.negrita} onChange={(v) => set('negrita', v)} />
          </div>

          <div className="space-y-3 lg:sticky lg:top-40">
            <SubtitlePreview style={style} lines={blocks[0]} k={k} className="mx-auto rounded-xl shadow-xl" />
            <Field label="Texto de prueba" hint={`Se parte en ${blocks.length} subtítulo${blocks.length === 1 ? '' : 's'}. La vista previa es aproximada.`}>
              <textarea rows={3} className={`${inputCls} h-auto py-2.5`} value={sample} onChange={(e) => setSample(e.target.value)} />
            </Field>
          </div>
        </div>
      )}
    </>
  )
}
