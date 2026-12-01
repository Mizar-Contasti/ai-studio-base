// Estudio › LoRAs: entrenar un LoRA del proyecto (ai-toolkit, Qwen-Image 2.1 Turbo) con imágenes de sus personajes y
// probarlo en ComfyUI. Cada proyecto tiene los suyos en <local_dir>\loras\<nombre>\ (studio_lora.py).
// Solo entrena un LoRA a la vez en todo el servidor y, mientras tanto, la GPU queda reservada.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Clock,
  Cpu,
  ImageIcon,
  Layers,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  ScrollText,
  Sparkles,
  Square,
  StepForward,
  Trash2,
  TrendingDown,
  Wand2,
  X,
} from 'lucide-react'
import {
  api,
  type LoraAjustes,
  type LoraDetail,
  type LoraEstado,
  type LoraItem,
  type LoraJob,
  type LorasList,
  type LoraSourceGroup,
} from '../api'
import { PageActions } from './ui/PageChrome'
import { Modal } from './ui/Modal'
import { Select } from './ui/Select'
import { EmptyState } from './ui/EmptyState'
import { Field, SwitchRow, areaCls, btnDanger, btnGhost, btnOutline, btnPrimary, btnText, iconBtn, inputCls } from './ui/controls'

interface Props {
  projectId: string
  onNotify: (msg: string) => void
  onError: (err: unknown) => void
}

// Segundos por paso aproximados en una GPU de 16 GB: 512 px medido (unos 2,4 s); 768 px, estimado
// (unas 2,2 veces más píxeles). La estimación suma ~2 min de carga, checkpoints y muestras.
const SEG_POR_PASO: Record<string, number> = { '512': 2.4, '512,768': 3.8, '768': 5.3 }
const TRIGGER_RX = /^[A-Za-z][A-Za-z0-9_]{2,31}$/

const PASOS_OPC = [500, 1000, 1500, 2000, 2500].map((n) => ({ value: String(n), label: `${n} pasos`, hint: n === 1500 ? 'recomendado' : undefined }))
const RES_OPC = [
  { value: '512', label: '512 px', hint: 'rápido' },
  { value: '512,768', label: '512 + 768 px', hint: 'más detalle' },
  { value: '768', label: '768 px', hint: 'lento' },
]
const RANGO_OPC = [
  { value: '8', label: 'Rango 8', hint: 'ligero' },
  { value: '16', label: 'Rango 16', hint: 'recomendado' },
  { value: '32', label: 'Rango 32', hint: 'más capacidad' },
]

export function slugify(s: string): string {
  return (s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
}

/** Palabra rara y única: consonantes del nombre + inicio del proyecto (robot + mi_serie → rbtmis). */
function suggestTrigger(nombre: string, projectId: string): string {
  const s = slugify(nombre).replace(/_/g, '')
  let base = s.replace(/[aeiou]/g, '').slice(0, 3)
  if (base.length < 3) base = (base + s).slice(0, 3)
  const t = `${base}${slugify(projectId).replace(/_/g, '').slice(0, 3)}`
  return /^[a-z]/.test(t) ? t : `l${t}`
}

export function fmtDur(sec?: number | null): string {
  const s = Math.max(0, Math.round(sec || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h) return `${h} h ${m} min`
  if (m) return `${m} min ${s % 60 ? `${s % 60} s` : ''}`.trim()
  return `${s} s`
}

const resKey = (r: number[] | undefined) => (r && r.length ? [...r].sort((a, b) => a - b).join(',') : '512')
const estimar = (pasos: number, res: string) => fmtDur(pasos * (SEG_POR_PASO[res] ?? SEG_POR_PASO['512']) + 120)
const gb = (mb?: number) => (mb ? `${(mb / 1024).toFixed(1)} GB` : '—')

const ESTADO: Record<LoraEstado, { label: string; cls: string }> = {
  nuevo: { label: 'Sin entrenar', cls: 'bg-white/5 text-slate-300' },
  entrenando: { label: 'Entrenando', cls: 'bg-amber-500/15 text-amber-500' },
  listo: { label: 'Listo', cls: 'bg-emerald-500/15 text-emerald-300' },
  parado: { label: 'Parado', cls: 'bg-amber-500/10 text-amber-300' },
  interrumpido: { label: 'Interrumpido', cls: 'bg-amber-500/10 text-amber-300' },
  error: { label: 'Error', cls: 'bg-orange-500/15 text-orange-400' },
}

function EstadoChip({ estado }: { estado: LoraEstado }) {
  const e = ESTADO[estado] || ESTADO.nuevo
  return (
    <span className={`px-2 py-0.5 rounded-md text-[11px] font-medium inline-flex items-center gap-1 ${e.cls}`}>
      {estado === 'entrenando' && <Loader2 className="w-3 h-3 animate-spin" />}
      {e.label}
    </span>
  )
}

function Dato({ icon, label, value }: { icon: React.ReactNode; label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2.5 min-w-0">
      <span className="w-8 h-8 shrink-0 rounded-lg bg-amber-500/8 text-amber-500 inline-flex items-center justify-center [&>svg]:w-4 [&>svg]:h-4">{icon}</span>
      <div className="min-w-0">
        <div className="text-[10.5px] text-slate-400">{label}</div>
        <div className="text-sm font-bold text-amber-500 tabular-nums truncate">{value}</div>
      </div>
    </div>
  )
}

function Bar({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0
  return (
    <div className="h-2 rounded-full bg-white/8 overflow-hidden" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}>
      <div className="h-full rounded-full bg-amber-500 transition-[width] duration-700" style={{ width: `${pct}%` }} />
    </div>
  )
}

// ------------------------------------------------------------------------------------------- registro
function LogBox({ projectId, nombre, live }: { projectId: string; nombre: string; live: boolean }) {
  const [lines, setLines] = useState<string[]>([])
  const [err, setErr] = useState('')
  const box = useRef<HTMLPreElement>(null)

  useEffect(() => {
    let alive = true
    const tick = () =>
      api
        .loraLog(projectId, nombre, 200)
        .then((r) => {
          if (!alive) return
          setLines(r.lineas)
          setErr('')
          requestAnimationFrame(() => box.current?.scrollTo({ top: box.current.scrollHeight }))
        })
        .catch((e) => alive && setErr(e instanceof Error ? e.message : String(e)))
    tick()
    const t = live ? setInterval(tick, 4000) : undefined
    return () => {
      alive = false
      if (t) clearInterval(t)
    }
  }, [projectId, nombre, live])

  return (
    <pre ref={box} className="max-h-64 overflow-auto rounded-lg bg-sunken border border-white/8 p-3 text-[10.5px] leading-[1.45] text-slate-300 whitespace-pre-wrap break-all font-mono">
      {err ? `No se pudo leer el registro: ${err}` : lines.length ? lines.join('\n') : 'El registro está vacío.'}
    </pre>
  )
}

// ------------------------------------------------------------------------------------------- trabajo en marcha
function TrainingBanner({ job, projectId, onStop, stopping }: { job: LoraJob; projectId: string; onStop: () => void; stopping: boolean }) {
  const [showLog, setShowLog] = useState(false)
  const mine = job.proyecto === projectId
  const pasos = job.pasos || 0
  const paso = job.paso || 0
  return (
    <div className="card p-5 space-y-4" data-active="true">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Loader2 className="w-4 h-4 animate-spin text-amber-500" />
            {job.huerfano ? 'Hay un entrenamiento suelto en marcha' : `Entrenando «${job.nombre}»${mine ? '' : ` del proyecto ${job.proyecto}`}`}
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            {job.huerfano
              ? job.mensaje
              : `${job.fase}${job.version ? ` · versión ${job.version}` : ''} · la GPU está reservada: no se generan imágenes, vídeos ni voces hasta que acabe.`}
          </p>
        </div>
        <div className="flex gap-2">
          {mine && !job.huerfano && (
            <button className={btnGhost} onClick={() => setShowLog((v) => !v)}>
              <ScrollText className="w-3.5 h-3.5" /> {showLog ? 'Ocultar registro' : 'Registro'}
            </button>
          )}
          {(mine || job.huerfano) && (
            <button className={btnDanger} onClick={onStop} disabled={stopping}>
              {stopping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Square className="w-3.5 h-3.5" />} Parar
            </button>
          )}
        </div>
      </div>
      {!job.huerfano && (
        <>
          <div className="space-y-1.5">
            <Bar value={paso} max={pasos} />
            <div className="flex justify-between text-[11px] text-slate-400 tabular-nums">
              <span>
                Paso {paso} de {pasos}
              </span>
              <span>{pasos ? Math.round((paso / pasos) * 100) : 0} %</span>
            </div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <Dato icon={<Clock />} label="Quedan" value={job.restante_seg ? `~${fmtDur(job.restante_seg)}` : '—'} />
            <Dato icon={<TrendingDown />} label="Pérdida" value={job.perdida != null ? job.perdida.toFixed(3) : '—'} />
            <Dato icon={<Cpu />} label="VRAM (pico)" value={`${gb(job.vram_mb)} (${gb(job.vram_pico_mb)})`} />
            <Dato icon={<Layers />} label="Tiempo" value={fmtDur(job.segundos)} />
          </div>
        </>
      )}
      {showLog && mine && job.nombre && <LogBox projectId={projectId} nombre={job.nombre} live />}
    </div>
  )
}

// ------------------------------------------------------------------------------------------- ajustes del entrenamiento
function TrainModal({
  lora,
  open,
  continuar,
  onClose,
  onStart,
}: {
  lora: LoraItem
  open: boolean
  continuar: boolean
  onClose: () => void
  onStart: (ajustes: Partial<LoraAjustes>, continuar: boolean) => Promise<void>
}) {
  const [pasos, setPasos] = useState(String(lora.ajustes.pasos))
  const [res, setRes] = useState(resKey(lora.ajustes.resolucion))
  const [rango, setRango] = useState(String(lora.ajustes.rango))
  const [muestras, setMuestras] = useState(lora.ajustes.muestras)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setPasos(String(lora.ajustes.pasos))
    setRes(resKey(lora.ajustes.resolucion))
    setRango(String(lora.ajustes.rango))
    setMuestras(lora.ajustes.muestras)
  }, [open, lora])

  const pasosOpc = PASOS_OPC.some((o) => o.value === pasos) ? PASOS_OPC : [...PASOS_OPC, { value: pasos, label: `${pasos} pasos`, hint: undefined }]
  const go = async () => {
    setBusy(true)
    try {
      await onStart({ pasos: Number(pasos), resolucion: res.split(',').map(Number), rango: Number(rango), muestras }, continuar)
      onClose()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={continuar ? `Continuar «${lora.nombre}»` : `Entrenar «${lora.nombre}»`}
      description={
        continuar
          ? 'Sigue el último entrenamiento desde su último checkpoint, con los mismos ajustes.'
          : `${lora.imagenes} imágenes · palabra de activación ${lora.trigger}. Cada entrenamiento crea una versión nueva.`
      }
      footer={
        <>
          <button className={btnText} onClick={onClose}>
            Cancelar
          </button>
          <button className={btnPrimary} onClick={go} disabled={busy}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />} {continuar ? 'Continuar' : 'Entrenar'}
          </button>
        </>
      }
    >
      <div className="space-y-5">
        {!continuar && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Field label="Pasos">
              <Select value={pasos} onChange={setPasos} options={pasosOpc} ariaLabel="Pasos" />
            </Field>
            <Field label="Resolución">
              <Select value={res} onChange={setRes} options={RES_OPC} ariaLabel="Resolución" />
            </Field>
            <Field label="Rango">
              <Select value={rango} onChange={setRango} options={RANGO_OPC} ariaLabel="Rango" />
            </Field>
          </div>
        )}
        {!continuar && (
          <SwitchRow
            title="Muestras durante el entrenamiento"
            description={`ai-toolkit genera una imagen de prueba cada ${lora.ajustes.guardar_cada} pasos (tarda un poco más).`}
            checked={muestras}
            onChange={setMuestras}
          />
        )}
        <p className="text-xs text-slate-400">
          Tiempo estimado: <span className="text-amber-500 font-semibold">~{estimar(Number(pasos), res)}</span>. Mientras entrena, la GPU queda
          reservada para el LoRA: ComfyUI se para y vuelve a arrancar al terminar.
        </p>
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------------------------------------- nuevo LoRA
interface SelItem {
  fuente: string
  archivo: string
  descripcion: string
  url: string | null
}

function NewLoraModal({
  open,
  projectId,
  defaults,
  canTrain,
  onClose,
  onCreated,
  onError,
}: {
  open: boolean
  projectId: string
  defaults: LoraAjustes | null
  canTrain: boolean
  onClose: () => void
  onCreated: (nombre: string, msg: string) => void
  onError: (e: unknown) => void
}) {
  const [grupos, setGrupos] = useState<LoraSourceGroup[] | null>(null)
  const [fuente, setFuente] = useState('')
  const [nombre, setNombre] = useState('')
  const [trigger, setTrigger] = useState('')
  const [triggerTouched, setTriggerTouched] = useState(false)
  const [sel, setSel] = useState<SelItem[]>([])
  const [pasos, setPasos] = useState('1500')
  const [res, setRes] = useState('512')
  const [rango, setRango] = useState('16')
  const [muestras, setMuestras] = useState(true)
  const [entrenar, setEntrenar] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!open) return
    setNombre('')
    setTrigger('')
    setTriggerTouched(false)
    setSel([])
    setPasos(String(defaults?.pasos ?? 1500))
    setRes(resKey(defaults?.resolucion))
    setRango(String(defaults?.rango ?? 16))
    setMuestras(defaults?.muestras ?? true)
    setEntrenar(canTrain)
    setGrupos(null)
    api
      .loraSources(projectId)
      .then((r) => {
        setGrupos(r.grupos)
        const best = [...r.grupos].sort((a, b) => b.imagenes.length - a.imagenes.length)[0]
        setFuente(best?.fuente || '')
      })
      .catch(onError)
  }, [open, projectId])

  useEffect(() => {
    if (!triggerTouched) setTrigger(nombre ? suggestTrigger(nombre, projectId) : '')
  }, [nombre, triggerTouched, projectId])

  const grupo = grupos?.find((g) => g.fuente === fuente)
  const key = (f: string, a: string) => `${f}|${a}`
  const selKeys = useMemo(() => new Set(sel.map((s) => key(s.fuente, s.archivo))), [sel])

  const pickGroup = (f: string) => {
    setFuente(f)
    const g = grupos?.find((x) => x.fuente === f)
    if (g?.personaje && !nombre) setNombre(g.personaje)
  }

  const toggle = (g: LoraSourceGroup, archivo: string) => {
    const k = key(g.fuente, archivo)
    if (selKeys.has(k)) setSel((s) => s.filter((x) => key(x.fuente, x.archivo) !== k))
    else {
      const im = g.imagenes.find((i) => i.archivo === archivo)
      setSel((s) => [...s, { fuente: g.fuente, archivo, descripcion: im?.sugerencia || '', url: im?.url || null }])
      if (g.personaje && !nombre) setNombre(g.personaje)
    }
  }

  const selectGood = () => {
    if (!grupo) return
    const add = grupo.imagenes
      .filter((i) => !i.mosaico && !i.duplicada_de && !selKeys.has(key(grupo.fuente, i.archivo)))
      .map((i) => ({ fuente: grupo.fuente, archivo: i.archivo, descripcion: i.sugerencia, url: i.url }))
    setSel((s) => [...s, ...add])
    if (grupo.personaje && !nombre) setNombre(grupo.personaje)
  }
  const selectNone = () => grupo && setSel((s) => s.filter((x) => x.fuente !== grupo.fuente))

  const trigOk = TRIGGER_RX.test(trigger)
  const valid = !!slugify(nombre) && trigOk && sel.length > 0

  const create = async () => {
    setBusy(true)
    try {
      const r = await api.createLora(projectId, {
        nombre: slugify(nombre),
        trigger,
        imagenes: sel.map(({ fuente: f, archivo, descripcion }) => ({ fuente: f, archivo, descripcion })),
        ajustes: { pasos: Number(pasos), resolucion: res.split(',').map(Number), rango: Number(rango), muestras },
        entrenar: entrenar && canTrain,
      })
      const extra = r.avisos?.length ? ` (${r.avisos.join('; ')})` : ''
      onCreated(r.lora.nombre, `${r.trabajo ? 'LoRA creado y entrenando' : 'LoRA creado'}: «${r.lora.nombre}», ${r.lora.imagenes} imágenes${extra}`)
      onClose()
    } catch (e) {
      onError(e)
    } finally {
      setBusy(false)
    }
  }

  const grupoOpc = (grupos || []).map((g) => ({
    value: g.fuente,
    label: g.nombre,
    hint: `${g.imagenes.length} ${g.imagenes.length === 1 ? 'imagen' : 'imágenes'}`,
    group: g.tipo === 'personaje' ? 'Personajes' : 'Proyecto',
  }))

  return (
    <Modal
      open={open}
      onClose={onClose}
      shape="wide"
      title="Nuevo LoRA"
      description="Elige imágenes del personaje (el master y sus variantes), una palabra de activación y una descripción corta de lo que cambia en cada imagen."
      footer={
        <>
          <span className="mr-auto text-[11px] text-slate-400">
            {sel.length} {sel.length === 1 ? 'imagen elegida' : 'imágenes elegidas'}
            {sel.length > 0 && sel.length < 10 && ' · para un personaje conviene tener 15-30 variadas'}
          </span>
          <button className={btnText} onClick={onClose}>
            Cancelar
          </button>
          <button className={btnPrimary} onClick={create} disabled={!valid || busy}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : entrenar && canTrain ? <Play className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
            {entrenar && canTrain ? 'Crear y entrenar' : 'Crear LoRA'}
          </button>
        </>
      }
    >
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6">
        <div className="space-y-5 min-w-0">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Nombre" required hint={nombre && slugify(nombre) !== nombre ? `Se guardará como ${slugify(nombre)}` : 'Letras, números y _'}>
              <input className={inputCls} value={nombre} onChange={(e) => setNombre(e.target.value)} placeholder="robot" />
            </Field>
            <Field
              label="Palabra de activación"
              required
              hint={trigger && !trigOk ? 'Una sola palabra de 3-32 letras o números, sin espacios' : 'Rara y única: escríbela en el prompt para activar el LoRA'}
            >
              <input
                className={`${inputCls} font-mono`}
                value={trigger}
                onChange={(e) => {
                  setTrigger(e.target.value.trim())
                  setTriggerTouched(true)
                }}
                placeholder="rbtmis"
              />
            </Field>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <Field label="Imágenes de" className="flex-1 min-w-[220px]">
              <Select value={fuente} onChange={pickGroup} options={grupoOpc} placeholder={grupos ? 'Sin imágenes' : 'Cargando…'} ariaLabel="Imágenes de" />
            </Field>
            <button className={btnGhost} onClick={selectGood} disabled={!grupo} title="Todas menos los mosaicos y las repetidas">
              <Check className="w-3.5 h-3.5" /> Elegir todas
            </button>
            <button className={btnText} onClick={selectNone} disabled={!grupo}>
              Ninguna
            </button>
          </div>

          {!grupos ? (
            <div className="py-10 text-center text-slate-400">
              <Loader2 className="w-5 h-5 animate-spin mx-auto" />
            </div>
          ) : !grupo ? (
            <EmptyState variant="simple" text="Este proyecto aún no tiene personajes ni imágenes. Crea antes un personaje con su master y variantes." />
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-5 xl:grid-cols-6 gap-2 max-h-[300px] overflow-y-auto pr-1">
              {grupo.imagenes.map((im) => {
                const on = selKeys.has(key(grupo.fuente, im.archivo))
                return (
                  <button
                    key={im.archivo}
                    type="button"
                    onClick={() => toggle(grupo, im.archivo)}
                    title={`${im.archivo} · ${im.ancho}×${im.alto}${im.duplicada_de ? ` · igual que ${im.duplicada_de}` : ''}`}
                    className={`relative aspect-square rounded-lg overflow-hidden bg-sunken border cursor-pointer transition ${
                      on ? 'border-amber-500 ring-2 ring-amber-500/40' : 'border-white/10 hover:border-amber-500/40'
                    } ${im.mosaico || im.duplicada_de ? 'opacity-60' : ''}`}
                  >
                    {im.url && <img src={im.url} alt={im.archivo} loading="lazy" className="w-full h-full object-cover" />}
                    {on && (
                      <span className="absolute top-1 right-1 w-5 h-5 rounded-full bg-amber-500 text-slate-950 inline-flex items-center justify-center">
                        <Check className="w-3.5 h-3.5" />
                      </span>
                    )}
                    {(im.master || im.mosaico || im.duplicada_de) && (
                      <span className="absolute bottom-1 left-1 px-1.5 rounded bg-black/70 text-[9.5px] font-semibold text-slate-100">
                        {im.master ? 'Master' : im.mosaico ? 'Mosaico' : 'Repetida'}
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          )}

          {sel.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-semibold text-slate-400">Descripciones: lo que cambia en cada imagen (pose, acción, fondo, encuadre), no cómo es el personaje</div>
              <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-1">
                {sel.map((s, i) => (
                  <div key={key(s.fuente, s.archivo)} className="flex items-center gap-2">
                    <span className="w-10 h-10 shrink-0 rounded-md overflow-hidden bg-sunken border border-white/8">
                      {s.url && <img src={s.url} alt="" className="w-full h-full object-cover" />}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-amber-500">{trigger || 'trigger'},</span>
                    <input
                      className={`${inputCls} h-9`}
                      value={s.descripcion}
                      aria-label={`Descripción de ${s.archivo}`}
                      placeholder={s.archivo}
                      onChange={(e) => {
                        const v = e.target.value
                        setSel((arr) => arr.map((x, j) => (j === i ? { ...x, descripcion: v } : x)))
                      }}
                    />
                    <button className={iconBtn} aria-label={`Quitar ${s.archivo}`} onClick={() => setSel((arr) => arr.filter((_, j) => j !== i))}>
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="space-y-5">
          <div className="text-[11px] font-semibold text-slate-400">Entrenamiento</div>
          <Field label="Pasos">
            <Select value={pasos} onChange={setPasos} options={PASOS_OPC} ariaLabel="Pasos" />
          </Field>
          <Field label="Resolución">
            <Select value={res} onChange={setRes} options={RES_OPC} ariaLabel="Resolución" />
          </Field>
          <Field label="Rango" hint="Más rango aprende más detalle, pero el archivo pesa más">
            <Select value={rango} onChange={setRango} options={RANGO_OPC} ariaLabel="Rango" />
          </Field>
          <div>
            <SwitchRow title="Muestras" description="Una imagen de prueba en cada checkpoint." checked={muestras} onChange={setMuestras} />
            <SwitchRow
              title="Entrenar al crear"
              description={canTrain ? 'Si no, se crea el dataset y lo entrenas luego.' : 'Ahora no se puede: la GPU está ocupada o falta ai-toolkit.'}
              checked={entrenar && canTrain}
              onChange={setEntrenar}
              disabled={!canTrain}
            />
          </div>
          <p className="text-xs text-slate-400">
            Tiempo estimado: <span className="text-amber-500 font-semibold">~{estimar(Number(pasos), res)}</span>. Mientras entrena, no se generan
            imágenes, vídeos ni voces.
          </p>
        </div>
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------------------------------------- tarjeta
function LoraCard({ l, active, onOpen }: { l: LoraItem; active: boolean; onOpen: () => void }) {
  const ult = l.ultimo_entrenamiento
  return (
    <button
      type="button"
      onClick={onOpen}
      data-active={active ? 'true' : undefined}
      data-tone={l.estado === 'listo' && !active ? 'ok' : undefined}
      className="card card-hover overflow-hidden text-left flex flex-col cursor-pointer"
    >
      <div className="aspect-[4/3] bg-sunken overflow-hidden">
        {l.portada_url ? (
          <img src={l.portada_url} alt={l.nombre} loading="lazy" className="w-full h-full object-cover" />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-slate-600">
            <Sparkles className="w-8 h-8" />
          </div>
        )}
      </div>
      <div className="p-3.5 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold text-slate-100 truncate">{l.nombre}</span>
          <EstadoChip estado={l.estado} />
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400">
          <span className="font-mono text-amber-500">{l.trigger}</span>
          <span>· {l.imagenes} imágenes</span>
          <span>· {l.ajustes.pasos} pasos</span>
          <span>· {resKey(l.ajustes.resolucion).replace(',', '+')} px</span>
        </div>
        <div className="text-[10.5px] text-slate-500">
          {l.archivo ? `v${l.version} · ${l.mb} MB` : 'Sin versión entrenada'}
          {ult ? ` · ${ult.fin.slice(0, 16)}` : ''}
        </div>
      </div>
    </button>
  )
}

// ------------------------------------------------------------------------------------------- ficha y «Probar»
function LoraPanel({
  projectId,
  lora,
  job,
  canTrain,
  onClose,
  onChanged,
  onDeleted,
  onTrain,
  onStop,
  stopping,
  onNotify,
  onError,
}: {
  projectId: string
  lora: LoraDetail
  job: LoraJob | undefined
  canTrain: boolean
  onClose: () => void
  onChanged: (l: LoraDetail) => void
  onDeleted: () => void
  onTrain: (continuar: boolean) => void
  onStop: () => void
  stopping: boolean
  onNotify: (m: string) => void
  onError: (e: unknown) => void
}) {
  const training = lora.estado === 'entrenando'
  const gpuBusy = !!job?.running
  const [prompt, setPrompt] = useState('')
  const [fuerza, setFuerza] = useState(0.9)
  const [semilla, setSemilla] = useState('0')
  const [ckpt, setCkpt] = useState('')
  const [generating, setGenerating] = useState(false)
  const [shown, setShown] = useState(0)
  const [descs, setDescs] = useState<Record<string, string>>({})
  const [savingDescs, setSavingDescs] = useState(false)
  const [confirmDel, setConfirmDel] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [showLog, setShowLog] = useState(false)

  useEffect(() => {
    setPrompt('')
    setSemilla('0')
    setShown(0)
    setDescs({})
    setShowLog(false)
  }, [lora.nombre])

  useEffect(() => {
    setCkpt(lora.archivo ? '' : lora.checkpoints.length ? lora.checkpoints[lora.checkpoints.length - 1].archivo : '')
  }, [lora.nombre, lora.archivo, lora.checkpoints.length])

  const verOpc = [
    ...(lora.archivo ? [{ value: '', label: `Versión ${lora.version} (final)`, hint: `${lora.mb} MB` }] : []),
    ...[...lora.checkpoints].reverse().map((c) => ({ value: c.archivo, label: `Paso ${c.paso}`, hint: `checkpoint v${lora.version}` })),
  ]
  const canGenerate = !gpuBusy && (!!lora.archivo || !!ckpt) && prompt.trim().length > 0
  const prueba = lora.pruebas[shown]
  const dirty = Object.keys(descs).length > 0
  const ult = lora.ultimo_entrenamiento
  const puedeContinuar = !!ult && (ult.resultado === 'parado' || ult.resultado === 'error') && lora.checkpoints.length > 0

  const generar = async () => {
    setGenerating(true)
    try {
      const r = await api.generateWithLora(projectId, lora.nombre, { prompt: prompt.trim(), fuerza, semilla: Number(semilla) || 0, checkpoint: ckpt })
      const det = await api.getLora(projectId, lora.nombre)
      onChanged(det.lora)
      setShown(0)
      onNotify(`Imagen generada en ${r.imagen.gen_sec} s (semilla ${r.imagen.semilla}): ${r.imagen.archivo}`)
    } catch (e) {
      onError(e)
    } finally {
      setGenerating(false)
    }
  }

  const saveDescs = async () => {
    setSavingDescs(true)
    try {
      const r = await api.updateLora(projectId, lora.nombre, { descripciones: descs })
      onChanged(r.lora)
      setDescs({})
      onNotify('Descripciones guardadas: se usan en el próximo entrenamiento')
    } catch (e) {
      onError(e)
    } finally {
      setSavingDescs(false)
    }
  }

  const borrar = async () => {
    setDeleting(true)
    try {
      await api.deleteLora(projectId, lora.nombre)
      setConfirmDel(false)
      onNotify(`LoRA «${lora.nombre}» borrado`)
      onDeleted()
    } catch (e) {
      onError(e)
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="card p-5 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold text-slate-100">{lora.nombre}</h3>
            <EstadoChip estado={lora.estado} />
            <span className="px-2 py-0.5 rounded-md border border-amber-500/40 font-mono text-[11px] text-amber-500">{lora.trigger}</span>
          </div>
          <p className="mt-1 text-[11px] text-slate-400 break-all">{lora.dir}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {training ? (
            <button className={btnDanger} onClick={onStop} disabled={stopping}>
              {stopping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Square className="w-3.5 h-3.5" />} Parar
            </button>
          ) : (
            <>
              {puedeContinuar && (
                <button className={btnGhost} onClick={() => onTrain(true)} disabled={!canTrain} title="Seguir desde el último checkpoint">
                  <StepForward className="w-3.5 h-3.5" /> Continuar
                </button>
              )}
              <button className={btnOutline} onClick={() => onTrain(false)} disabled={!canTrain}>
                <Play className="w-3.5 h-3.5" /> {lora.version ? 'Reentrenar' : 'Entrenar'}
              </button>
              <button className={iconBtn} aria-label="Borrar el LoRA" title="Borrar el LoRA" onClick={() => setConfirmDel(true)}>
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          <button className={iconBtn} aria-label="Cerrar la ficha" onClick={onClose}>
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Probar */}
        <section className="space-y-4">
          <div className="text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5">
            <Wand2 className="w-4 h-4 text-amber-500" /> Probar
          </div>
          <Field label="Prompt" hint={`Si no escribes ${lora.trigger}, se añade al principio.`}>
            <textarea
              rows={3}
              className={areaCls}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={`${lora.trigger} sentado junto a un río al atardecer, ilustración`}
            />
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-start">
            <Field label="Versión">
              <Select value={ckpt} onChange={setCkpt} options={verOpc} placeholder="Sin versiones" ariaLabel="Versión del LoRA" disabled={!verOpc.length} />
            </Field>
            <Field label="Semilla" hint="0 = al azar">
              <input className={inputCls} type="number" min={0} value={semilla} onChange={(e) => setSemilla(e.target.value)} />
            </Field>
            <label className="block pt-1">
              <span className="flex items-center justify-between text-[11px] font-semibold text-slate-400">
                Fuerza <span className="tabular-nums text-amber-500">{fuerza.toFixed(2)}</span>
              </span>
              <input type="range" min={0} max={1.5} step={0.05} value={fuerza} onChange={(e) => setFuerza(Number(e.target.value))} className="w-full accent-amber-500" />
              <span className="block text-[10.5px] text-slate-500">0 = sin LoRA, para comparar</span>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button className={btnPrimary} onClick={generar} disabled={!canGenerate || generating}>
              {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wand2 className="w-4 h-4" />} {generating ? 'Generando (~30-90 s)…' : 'Generar'}
            </button>
            {prueba && (
              <button className={btnText} onClick={() => setSemilla(String(prueba.semilla))} title="Repetir con la misma semilla (por ejemplo, con otra fuerza)">
                Usar la semilla {prueba.semilla}
              </button>
            )}
            {gpuBusy && <span className="text-[11px] text-slate-400">La GPU está entrenando: se podrá probar al terminar.</span>}
            {!gpuBusy && !lora.archivo && !lora.checkpoints.length && <span className="text-[11px] text-slate-400">Entrénalo primero.</span>}
          </div>

          {prueba ? (
            <div className="space-y-2">
              <div className="rounded-xl overflow-hidden bg-sunken border border-white/8 flex items-center justify-center max-h-[560px]">
                {prueba.url && <img src={prueba.url} alt={prueba.prompt} className="max-h-[560px] w-auto object-contain" />}
              </div>
              <p className="text-[11px] text-slate-400">
                {prueba.prompt} · fuerza {prueba.fuerza} · semilla {prueba.semilla} · {prueba.ancho}×{prueba.alto} · {prueba.gen_sec} s ·{' '}
                {prueba.checkpoint || 'final'}
              </p>
              {lora.pruebas.length > 1 && (
                <div className="flex gap-1.5 overflow-x-auto pb-1">
                  {lora.pruebas.map((p, i) => (
                    <button
                      key={p.archivo}
                      onClick={() => setShown(i)}
                      className={`w-14 h-14 shrink-0 rounded-md overflow-hidden border cursor-pointer ${i === shown ? 'border-amber-500' : 'border-white/10'}`}
                      title={p.prompt}
                    >
                      {p.url && <img src={p.url} alt="" className="w-full h-full object-cover" />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <EmptyState variant="simple" text="Las imágenes de prueba se guardan en la carpeta imagenes del proyecto." />
          )}
        </section>

        {/* Dataset y entrenamientos */}
        <section className="space-y-5 min-w-0">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5">
                <ImageIcon className="w-4 h-4 text-amber-500" /> Dataset ({lora.dataset.length})
              </span>
              {dirty && (
                <button className={btnGhost} onClick={saveDescs} disabled={savingDescs || training}>
                  {savingDescs ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />} Guardar descripciones
                </button>
              )}
            </div>
            <div className="space-y-1.5 max-h-[300px] overflow-y-auto pr-1">
              {lora.dataset.map((x) => (
                <div key={x.archivo} className="flex items-center gap-2">
                  <span className="w-10 h-10 shrink-0 rounded-md overflow-hidden bg-sunken border border-white/8">
                    {x.url && <img src={x.url} alt={x.archivo} loading="lazy" className="w-full h-full object-cover" />}
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-amber-500">{lora.trigger},</span>
                  <input
                    className={`${inputCls} h-9`}
                    aria-label={`Descripción de ${x.archivo}`}
                    value={descs[x.archivo] ?? x.descripcion}
                    disabled={training}
                    onChange={(e) => setDescs((d) => ({ ...d, [x.archivo]: e.target.value }))}
                    title={x.origen}
                  />
                </div>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-amber-500" /> Entrenamientos
              </span>
              {lora.entrenamientos.length > 0 && !training && (
                <button className={btnText} onClick={() => setShowLog((v) => !v)}>
                  <ScrollText className="w-3.5 h-3.5" /> {showLog ? 'Ocultar registro' : 'Registro'}
                </button>
              )}
            </div>
            {lora.entrenamientos.length === 0 ? (
              <EmptyState variant="simple" text="Aún no se ha entrenado." />
            ) : (
              <div className="space-y-1.5">
                {[...lora.entrenamientos].reverse().map((t, i) => (
                  <div key={`${t.version}-${t.inicio}-${i}`} className="rounded-lg border border-white/8 bg-sunken/60 px-3 py-2 text-[11px] text-slate-300">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-semibold text-slate-100">v{t.version}</span>
                      <EstadoChip estado={t.resultado} />
                      <span>
                        {t.pasos_hechos}/{t.pasos} pasos
                      </span>
                      <span>{(t.resolucion || []).join('+')} px</span>
                      <span>{fmtDur(t.segundos)}</span>
                      <span>VRAM pico {gb(t.vram_pico_mb)}</span>
                      {t.perdida != null && <span>pérdida {t.perdida.toFixed(3)}</span>}
                      <span className="text-slate-500">{t.fin}</span>
                    </div>
                    {t.error && <div className="mt-1 text-orange-400 break-words">{t.error}</div>}
                  </div>
                ))}
              </div>
            )}
            {showLog && <LogBox projectId={projectId} nombre={lora.nombre} live={false} />}
          </div>

          {lora.muestras.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-200">Muestras de ai-toolkit (v{lora.version})</div>
              <div className="grid grid-cols-4 sm:grid-cols-6 gap-1.5">
                {lora.muestras.map((s) => (
                  <a key={`${s.paso}-${s.indice}`} href={s.url || undefined} target="_blank" rel="noreferrer" className="relative block aspect-square rounded-md overflow-hidden bg-sunken border border-white/8">
                    {s.url && <img src={s.url} alt={`Paso ${s.paso}`} loading="lazy" className="w-full h-full object-cover" />}
                    <span className="absolute bottom-0.5 left-0.5 px-1 rounded bg-black/70 text-[9.5px] text-slate-100 tabular-nums">{s.paso}</span>
                  </a>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      <Modal
        open={confirmDel}
        onClose={() => setConfirmDel(false)}
        title={`Borrar el LoRA «${lora.nombre}»`}
        description="Se borran su dataset, todas sus versiones y checkpoints, y su enlace en ComfyUI. Las imágenes de prueba de la carpeta imagenes se quedan. No se puede deshacer."
        footer={
          <>
            <button className={btnText} onClick={() => setConfirmDel(false)}>
              Cancelar
            </button>
            <button className={btnDanger} onClick={borrar} disabled={deleting}>
              {deleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />} Borrar
            </button>
          </>
        }
      >
        <p className="text-xs text-slate-300">
          {lora.imagenes} imágenes · {lora.entrenamientos.length} entrenamientos · {lora.pruebas_n} pruebas
        </p>
      </Modal>
    </div>
  )
}

// ------------------------------------------------------------------------------------------- vista
export function LorasView({ projectId, onNotify, onError }: Props) {
  const [data, setData] = useState<LorasList | null>(null)
  const [loading, setLoading] = useState(false)
  const [sel, setSel] = useState('')
  const [detail, setDetail] = useState<LoraDetail | null>(null)
  const [creating, setCreating] = useState(false)
  const [trainFor, setTrainFor] = useState<{ continuar: boolean } | null>(null)
  const [stopping, setStopping] = useState(false)
  const wasRunning = useRef(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const r = await api.listLoras(projectId)
      setData(r)
      return r
    } finally {
      setLoading(false)
    }
  }, [projectId])

  const loadDetail = useCallback(
    async (nombre: string) => {
      try {
        const r = await api.getLora(projectId, nombre)
        setDetail(r.lora)
      } catch (e) {
        setDetail(null)
        setSel('')
        onError(e)
      }
    },
    [projectId, onError],
  )

  useEffect(() => {
    setSel('')
    setDetail(null)
    setData(null)
    load().catch(onError)
  }, [projectId, load, onError])

  useEffect(() => {
    if (sel) loadDetail(sel)
    else setDetail(null)
  }, [sel, loadDetail])

  const job = data?.trabajo
  const running = !!job?.running

  // Mientras entrena (aquí o en otro proyecto), refresca el progreso cada 3 s
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => load().catch(() => {}), 3000)
    return () => clearInterval(t)
  }, [running, load])

  // Al terminar: aviso y ficha al día
  useEffect(() => {
    if (wasRunning.current && !running && job && job.proyecto === projectId) {
      if (job.resultado === 'listo') onNotify(`LoRA «${job.nombre}» entrenado en ${fmtDur(job.segundos)} (VRAM pico ${gb(job.vram_pico_mb)})`)
      else if (job.resultado === 'parado') onNotify(`Entrenamiento de «${job.nombre}» parado: los checkpoints guardados se quedan`)
      else if (job.resultado === 'error') onError(new Error(`El entrenamiento de «${job.nombre}» falló: ${job.error || 'mira el registro'}`))
      if (sel) loadDetail(sel)
    }
    wasRunning.current = running
  }, [running])

  // La ficha abierta sigue el progreso del LoRA que entrena (checkpoints y muestras nuevos)
  useEffect(() => {
    if (!running || !sel || job?.nombre !== sel || job?.proyecto !== projectId) return
    const t = setInterval(() => loadDetail(sel), 15000)
    return () => clearInterval(t)
  }, [running, sel, job?.nombre, job?.proyecto, projectId, loadDetail])

  const installOk = !!data?.instalacion.ok
  const canTrain = installOk && !running
  const selItem = data?.loras.find((l) => l.nombre === sel)
  const panelLora = detail && detail.nombre === sel ? { ...detail, estado: selItem?.estado ?? detail.estado } : null

  const startTraining = async (ajustes: Partial<LoraAjustes>, continuar: boolean) => {
    if (!sel) return
    try {
      await api.trainLora(projectId, sel, { ajustes: continuar ? undefined : ajustes, continuar })
      onNotify(`Entrenamiento de «${sel}» en marcha`)
      await load()
      loadDetail(sel)
    } catch (e) {
      onError(e)
      throw e
    }
  }

  const stop = async () => {
    const nombre = job?.huerfano ? sel || '_' : job?.nombre
    if (!nombre) return
    setStopping(true)
    try {
      await api.stopLora(projectId, nombre)
      onNotify('Parando el entrenamiento…')
      await load()
    } catch (e) {
      onError(e)
    } finally {
      setStopping(false)
    }
  }

  return (
    <div className="space-y-5">
      <PageActions>
        <button className={btnGhost} onClick={() => load().catch(onError)}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Recargar
        </button>
        <button className={btnPrimary} onClick={() => setCreating(true)} disabled={!data}>
          <Plus className="w-4 h-4" /> Nuevo LoRA
        </button>
      </PageActions>

      {data && !installOk && (
        <div className="card p-4 text-xs text-slate-300 space-y-1">
          <div className="font-semibold text-orange-400">ai-toolkit no está listo: se pueden preparar datasets, pero no entrenar.</div>
          <ul className="list-disc pl-5 text-slate-400">
            {data.instalacion.faltan.map((f) => (
              <li key={f}>Falta {f}</li>
            ))}
          </ul>
        </div>
      )}

      {job?.running && <TrainingBanner job={job} projectId={projectId} onStop={stop} stopping={stopping} />}

      {!data ? (
        <div className="p-12 text-center text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mx-auto" />
        </div>
      ) : data.loras.length === 0 ? (
        <EmptyState
          icon={<Sparkles />}
          title="Aún no hay LoRAs en este proyecto"
          text="Un LoRA aprende un personaje a partir de su master y sus variantes. Luego basta con su palabra de activación en el prompt para que salga igual en cualquier escena."
          action={
            <button className={btnOutline} onClick={() => setCreating(true)}>
              <Plus className="w-4 h-4" /> Crear el primer LoRA
            </button>
          }
        />
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-4">
          {data.loras.map((l) => (
            <LoraCard key={l.nombre} l={l} active={l.nombre === sel} onOpen={() => setSel(l.nombre === sel ? '' : l.nombre)} />
          ))}
        </div>
      )}

      {panelLora && (
        <LoraPanel
          projectId={projectId}
          lora={panelLora}
          job={job}
          canTrain={canTrain}
          onClose={() => setSel('')}
          onChanged={setDetail}
          onDeleted={() => {
            setSel('')
            load().catch(onError)
          }}
          onTrain={(continuar) => setTrainFor({ continuar })}
          onStop={stop}
          stopping={stopping}
          onNotify={onNotify}
          onError={onError}
        />
      )}

      {selItem && (
        <TrainModal
          lora={selItem}
          open={!!trainFor}
          continuar={!!trainFor?.continuar}
          onClose={() => setTrainFor(null)}
          onStart={startTraining}
        />
      )}

      <NewLoraModal
        open={creating}
        projectId={projectId}
        defaults={data?.ajustes_por_defecto ?? null}
        canTrain={canTrain}
        onClose={() => setCreating(false)}
        onCreated={(nombre, msg) => {
          onNotify(msg)
          load().catch(onError)
          setSel(nombre)
        }}
        onError={onError}
      />
    </div>
  )
}

export default LorasView
