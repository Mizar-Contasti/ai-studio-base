// Benchmark (Pruebas > Benchmark): el mismo prompt en varios modelos locales, lado a lado. Pruebas > Pruebas reusa sus piezas.
//   Nueva prueba: empieza vacía; al lanzar se ve el progreso modelo a modelo y luego los resultados.
//   Historial:    tabla de las pruebas guardadas (la más reciente primero); al abrir una se cargan sus resultados
//                 y se puede borrar con confirmación en línea.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  FlaskConical,
  History,
  Image as ImageIcon,
  Loader2,
  Play,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react'
import { LazyImg } from './ui/LazyImg'
import { PageActions, PageTabs } from './ui/PageChrome'
import { EmptyState } from './ui/EmptyState'
import { Select } from './ui/Select'
import { Field, SwitchRow, areaCls, btnDanger, btnGhost, btnOutline, btnPrimary, btnText, iconBtn } from './ui/controls'
import {
  api,
  type BenchmarkModel,
  type BenchmarkPage,
  type BenchmarkPreset,
  type BenchmarkResultItem,
  type BenchmarkRun,
  type BenchmarkSummary,
} from '../api'

type Seccion = 'nueva' | 'historial'
const asSeccion = (s?: string): Seccion | null => (s === 'nueva' || s === 'historial' ? s : null)

interface Props {
  jobRunning: boolean
  onNotify: (msg: string) => void
  onError: (err: unknown) => void
  onCharacterSaved: () => void
  /** Proyecto activo, que se guarda con cada prueba. Si no llega, se toma de la dirección (#/<proyecto>/benchmark). */
  projectId?: string
  /** Pestaña de la dirección ('nueva' o 'historial'). Si no llega, la vista la lleva sola. */
  tab?: string
  onTabChange?: (tab: string) => void
}

const proyectoDeLaDireccion = (): string | undefined => {
  const p = window.location.hash.replace(/^#\/?/, '').split('/')[0]
  if (!p) return undefined
  try {
    return decodeURIComponent(p)
  } catch {
    return p
  }
}

export const fmtFecha = (s: string) => {
  const d = new Date((s || '').replace(' ', 'T'))
  if (Number.isNaN(d.getTime())) return s || '—'
  const otroAño = d.getFullYear() !== new Date().getFullYear()
  return d.toLocaleString('es', { day: 'numeric', month: 'short', ...(otroAño ? { year: 'numeric' } : {}), hour: '2-digit', minute: '2-digit' })
}

export const fmtSeg = (s: number | null | undefined) => {
  if (s == null) return '—'
  if (s < 60) return `${s.toLocaleString('es', { maximumFractionDigits: 1 })} s`
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`
}

const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`

const chip = 'inline-flex items-center gap-1 rounded-full h-5 px-2 text-[10px] font-bold whitespace-nowrap'

function EstadoChip({ estado }: { estado: BenchmarkSummary['estado'] }) {
  if (estado === 'en_curso')
    return (
      <span className={`${chip} bg-amber-500 text-slate-950`}>
        <Loader2 className="w-3 h-3 animate-spin" /> En curso
      </span>
    )
  if (estado === 'interrumpida') return <span className={`${chip} border border-orange-500/60 text-orange-400`}>Interrumpida</span>
  return <span className={`${chip} bg-emerald-500 text-black/87`}>Terminada</span>
}

function OrigenChip({ origen }: { origen: BenchmarkSummary['origen'] }) {
  if (!origen) return null
  return (
    <span
      className={`${chip} border border-slate-600 text-slate-300`}
      title={origen === 'anterior' ? 'Del historial de antes' : 'Rehecha a partir de sus imágenes: no se guardó el prompt ni los tiempos'}
    >
      {origen === 'anterior' ? 'Anterior' : 'Reconstruida'}
    </span>
  )
}

/** Mientras la prueba siga en curso, la vuelve a pedir cada 2 s (sin solapar peticiones). */
export function useSeguirPrueba(run: BenchmarkRun | null, onUpdate: (r: BenchmarkRun) => void, onError: (e: unknown) => void) {
  const cb = useRef({ onUpdate, onError })
  useEffect(() => {
    cb.current = { onUpdate, onError }
  })
  const id = run?.estado === 'en_curso' ? run.id : null
  useEffect(() => {
    if (!id) return
    let vivo = true
    let fallos = 0
    let t = 0
    const tick = async () => {
      try {
        const { prueba } = await api.getBenchmarkTest(id)
        fallos = 0
        if (!vivo) return
        cb.current.onUpdate(prueba)
        if (prueba.estado !== 'en_curso') return
      } catch (e) {
        if (!vivo) return
        if (++fallos >= 5) {
          cb.current.onError(e)
          return
        }
      }
      t = window.setTimeout(tick, 2000)
    }
    t = window.setTimeout(tick, 2000)
    return () => {
      vivo = false
      window.clearTimeout(t)
    }
  }, [id])
}

/** Resultado de un modelo: imagen, tiempo y «guardar como personaje». */
export function ResultCard({
  r,
  prompt,
  onNotify,
  onError,
  onCharacterSaved,
}: {
  r: BenchmarkResultItem
  prompt: string
  onNotify: (msg: string) => void
  onError: (err: unknown) => void
  onCharacterSaved: () => void
}) {
  const [slug, setSlug] = useState('')
  const [saving, setSaving] = useState(false)

  const guardar = async () => {
    if (!r.path) return
    if (!slug.trim()) {
      onNotify('Escribe el nombre del personaje (ej. robot, abuela, faro)')
      return
    }
    setSaving(true)
    try {
      await api.saveBenchmarkAsCharacter(r.path, slug.trim(), prompt)
      onNotify(`Personaje «${slug.trim()}» guardado como imagen principal`)
      setSlug('')
      onCharacterSaved()
    } catch (e) {
      onError(e)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="bg-sunken border border-white/8 rounded-xl overflow-hidden flex flex-col">
      <div className="px-3 py-2 border-b border-white/6 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-slate-100 truncate" title={r.model_name}>
          {r.model_name}
        </span>
        <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 tabular-nums shrink-0">
          <Clock className="w-3 h-3 text-amber-500" /> {fmtSeg(r.gen_sec)}
        </span>
      </div>
      {r.ok && r.image_url ? (
        <>
          <a href={r.image_url} target="_blank" rel="noreferrer" className="relative aspect-[3/4] bg-black/40 flex items-center justify-center overflow-hidden">
            <LazyImg src={r.image_url} alt={r.model_name} fit="contain" />
          </a>
          <div className="p-2.5 border-t border-white/6 flex items-center gap-1.5">
            <input
              type="text"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && guardar()}
              placeholder="Guardar como personaje (ej. robot)"
              className="flex-1 min-w-0 h-8 px-2.5 bg-panel border field text-[11px] text-slate-100 placeholder:text-slate-500"
            />
            <button onClick={guardar} disabled={saving} className={btnOutline}>
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              Guardar
            </button>
          </div>
        </>
      ) : (
        <div className="aspect-[3/4] p-6 text-center text-xs flex flex-col items-center justify-center gap-2">
          <ImageIcon className="w-6 h-6 text-slate-500" />
          {r.ok ? (
            <span className="text-slate-400">La imagen ya no está en el disco.</span>
          ) : (
            <span className="text-orange-400 break-words">Error: {r.error || 'no se generó imagen'}</span>
          )}
        </div>
      )}
    </div>
  )
}

/** Una prueba completa: cabecera, prompt, progreso y una tarjeta por modelo. */
function RunDetail({
  run,
  acciones,
  onNotify,
  onError,
  onCharacterSaved,
}: {
  run: BenchmarkRun
  acciones?: React.ReactNode
  onNotify: (msg: string) => void
  onError: (err: unknown) => void
  onCharacterSaved: () => void
}) {
  const hechos = run.results.length
  const total = run.models.length
  const enCurso = run.estado === 'en_curso'
  const dato = 'text-[11px] text-slate-400 tabular-nums'
  return (
    <div className="card p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <EstadoChip estado={run.estado} />
        <OrigenChip origen={run.origen} />
        <span className="text-xs font-semibold text-slate-100 tabular-nums">{fmtFecha(run.created_at)}</span>
        {run.project_name && <span className={dato}>· {run.project_name}</span>}
        {run.seed != null && <span className={dato}>· seed {run.seed}</span>}
        {run.use_style_anchor != null && <span className={dato}>· {run.use_style_anchor ? 'con ancla de estilo' : 'sin ancla de estilo'}</span>}
        {run.total_sec != null && <span className={dato}>· {fmtSeg(run.total_sec)} generando</span>}
        {acciones && <div className="ml-auto flex items-center gap-2">{acciones}</div>}
      </div>

      {run.prompt ? (
        <p className="text-xs text-slate-300 whitespace-pre-wrap bg-sunken border border-white/8 rounded-lg p-3 max-h-32 overflow-y-auto">{run.prompt}</p>
      ) : (
        <p className="text-xs text-slate-400 italic">
          {run.origen === 'reconstruida'
            ? 'Prueba rehecha a partir de sus imágenes: el prompt y los tiempos no se guardaron.'
            : 'Esta prueba no guardó el prompt.'}
        </p>
      )}

      {enCurso && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300">
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-500 shrink-0" />
              <span className="truncate">
                {hechos < total ? `Probando ${hechos + 1} de ${total}` : 'Terminando'}
                {run.actual ? `: ${run.actual}` : ''}
              </span>
            </span>
            <span className="tabular-nums text-slate-400 shrink-0">
              {hechos}/{total}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-white/8 overflow-hidden">
            <div className="h-full rounded-full bg-amber-500 transition-all" style={{ width: `${total ? (hechos / total) * 100 : 0}%` }} />
          </div>
        </div>
      )}
      {run.error && <p className="text-xs text-orange-400">La prueba se detuvo: {run.error}</p>}
      {run.estado === 'interrumpida' && (
        <p className="text-xs text-orange-400">Se cortó a mitad (se reinició el servidor): {plural(total - hechos, 'modelo quedó', 'modelos quedaron')} sin probar.</p>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
        {run.models.map((m, i) => {
          const r = run.results[i]
          if (r)
            return (
              <ResultCard
                key={`${run.id}-${i}`}
                r={r}
                prompt={run.prompt}
                onNotify={onNotify}
                onError={onError}
                onCharacterSaved={onCharacterSaved}
              />
            )
          const generando = enCurso && i === hechos
          return (
            <div key={`${run.id}-${i}`} className="bg-sunken border border-dashed border-white/12 rounded-xl overflow-hidden flex flex-col">
              <div className="px-3 py-2 border-b border-white/6 text-xs font-semibold text-slate-300 truncate">{m.name}</div>
              <div className="aspect-[3/4] flex flex-col items-center justify-center gap-2 text-xs text-slate-400">
                {generando ? (
                  <>
                    <Loader2 className="w-6 h-6 animate-spin text-amber-500" /> Generando…
                  </>
                ) : enCurso ? (
                  'En cola'
                ) : (
                  'Sin resultado'
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export const ModelBenchmarkView: React.FC<Props> = ({ jobRunning, onNotify, onError, onCharacterSaved, projectId, tab, onTabChange }) => {
  const [seccionLocal, setSeccionLocal] = useState<Seccion>('nueva')
  const seccion: Seccion = asSeccion(tab) || seccionLocal
  const setSeccion = (s: Seccion) => {
    setSeccionLocal(s)
    onTabChange?.(s)
  }

  // Modelos y prompts de ejemplo
  const [models, setModels] = useState<BenchmarkModel[]>([])
  const [presets, setPresets] = useState<BenchmarkPreset[]>([])
  const [anchors, setAnchors] = useState<string[]>([])
  const [loadingModels, setLoadingModels] = useState(true)
  // Nueva prueba
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [prompt, setPrompt] = useState('')
  const [useAnchor, setUseAnchor] = useState(true)
  const [launching, setLaunching] = useState(false)
  const [actual, setActual] = useState<BenchmarkRun | null>(null)
  // Historial
  const [pagina, setPagina] = useState<BenchmarkPage | null>(null)
  const [totalInicial, setTotalInicial] = useState<number | null>(null)
  const [perPage, setPerPage] = useState(20)
  const [loadingHist, setLoadingHist] = useState(false)
  const [abierta, setAbierta] = useState<BenchmarkRun | null>(null)
  const [abriendo, setAbriendo] = useState<string | null>(null)
  const [confirmarBorrar, setConfirmarBorrar] = useState(false)
  const [borrando, setBorrando] = useState(false)

  const loadModels = useCallback(async () => {
    setLoadingModels(true)
    try {
      const data = await api.listBenchmarkModels()
      const lista = data.models || []
      setModels(lista)
      setPresets(data.presets || [])
      setAnchors(data.style_anchors || [])
      const ids = lista.map((m) => m.id)
      setSelectedIds((prev) => {
        const siguen = prev.filter((id) => ids.includes(id))
        return siguen.length ? siguen : ids
      })
      setPrompt((p) => p || data.presets?.[0]?.prompt || '')
    } catch (e) {
      onError(e)
    } finally {
      setLoadingModels(false)
    }
  }, [onError])

  const loadHist = useCallback(
    async (page: number, pp: number) => {
      setLoadingHist(true)
      try {
        let data = await api.listBenchmarkTests(page, pp, { seccion: 'benchmark' })
        if (data.pruebas.length === 0 && page > 1) data = await api.listBenchmarkTests(data.pages, pp, { seccion: 'benchmark' })
        setPagina(data)
      } catch (e) {
        onError(e)
      } finally {
        setLoadingHist(false)
      }
    },
    [onError],
  )

  // Al entrar: modelos, y si hay una prueba corriendo (lanzada antes), «Nueva prueba» la sigue.
  useEffect(() => {
    loadModels()
    api
      .listBenchmarkTests(1, 1, { seccion: 'benchmark' })
      .then(async (d) => {
        setTotalInicial(d.total)
        if (!d.en_curso) return
        const { prueba } = await api.getBenchmarkTest(d.en_curso)
        if (prueba.seccion !== 'pruebas') setActual((a) => a || prueba)
      })
      .catch(onError)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (seccion === 'historial' && !abierta) loadHist(pagina?.page || 1, perPage)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seccion])

  useSeguirPrueba(
    actual,
    (r) => {
      setActual(r)
      if (r.estado !== 'en_curso') {
        const ok = r.results.filter((x) => x.ok).length
        onNotify(`Prueba terminada: ${ok} de ${plural(r.models.length, 'modelo', 'modelos')} con imagen`)
        if (seccion === 'historial' && !abierta) loadHist(pagina?.page || 1, perPage)
      }
    },
    onError,
  )
  useSeguirPrueba(abierta, setAbierta, onError)

  const toggleModel = (id: string) => setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))

  const running = actual?.estado === 'en_curso'
  const lanzar = async () => {
    if (!prompt.trim() || selectedIds.length === 0) return
    setLaunching(true)
    try {
      const res = await api.runBenchmark({
        prompt: prompt.trim(),
        model_ids: selectedIds,
        use_style_anchor: useAnchor,
        project_id: projectId || proyectoDeLaDireccion(),
        seccion: 'benchmark',
      })
      setActual(res.prueba)
    } catch (e) {
      onError(e)
    } finally {
      setLaunching(false)
    }
  }

  const abrir = async (id: string) => {
    setAbriendo(id)
    setConfirmarBorrar(false)
    try {
      const { prueba } = await api.getBenchmarkTest(id)
      setAbierta(prueba)
    } catch (e) {
      onError(e)
    } finally {
      setAbriendo(null)
    }
  }

  const cerrar = () => {
    setAbierta(null)
    setConfirmarBorrar(false)
    loadHist(pagina?.page || 1, perPage)
  }

  const borrar = async () => {
    if (!abierta) return
    setBorrando(true)
    try {
      const r = await api.deleteBenchmarkTest(abierta.id)
      onNotify(`Prueba borrada${r.imagenes_borradas ? ` con ${plural(r.imagenes_borradas, 'imagen', 'imágenes')}` : ''}`)
      if (actual?.id === abierta.id) setActual(null)
      cerrar()
    } catch (e) {
      onError(e)
    } finally {
      setBorrando(false)
    }
  }

  const filas = pagina?.pruebas || []
  const desde = pagina && pagina.total ? (pagina.page - 1) * pagina.per_page + 1 : 0
  const hasta = pagina ? Math.min(pagina.page * pagina.per_page, pagina.total) : 0
  const nImagenes = abierta ? abierta.results.filter((r) => r.path).length : 0

  return (
    <div className="space-y-4">
      <PageTabs
        label="Benchmark"
        active={seccion}
        onChange={(k) => setSeccion(k as Seccion)}
        tabs={[
          { key: 'nueva', label: 'Nueva prueba', icon: <FlaskConical />, badge: running ? 'en curso' : undefined },
          { key: 'historial', label: 'Historial', icon: <History />, badge: pagina ? pagina.total : (totalInicial ?? undefined) },
        ]}
      />
      <PageActions>
        {seccion === 'nueva' ? (
          <button onClick={loadModels} disabled={loadingModels} className={btnGhost}>
            <RefreshCw className={`w-3.5 h-3.5 ${loadingModels ? 'animate-spin' : ''}`} /> Detectar modelos
          </button>
        ) : (
          <button onClick={() => (abierta ? abrir(abierta.id) : loadHist(pagina?.page || 1, perPage))} disabled={loadingHist} className={btnGhost}>
            <RefreshCw className={`w-3.5 h-3.5 ${loadingHist ? 'animate-spin' : ''}`} /> Recargar
          </button>
        )}
      </PageActions>

      {seccion === 'nueva' && (
        <>
          <div className="card p-4 space-y-4">
            <p className="text-xs text-slate-400">
              Prueba el mismo prompt en varios modelos locales y compáralos lado a lado. Cada prueba queda guardada en Historial.
            </p>

            {presets.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-medium text-slate-400">Prompts de ejemplo</div>
                <div className="flex flex-wrap gap-1.5">
                  {presets.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => setPrompt(p.prompt)}
                      className={`px-2.5 py-1.5 rounded-lg border text-xs transition cursor-pointer ${
                        prompt === p.prompt
                          ? 'bg-amber-500/15 border-amber-500/50 text-amber-500'
                          : 'bg-white/5 hover:bg-white/10 border-white/14 text-slate-200'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <Field label="Prompt de prueba">
              <textarea
                rows={4}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Describe el personaje o la escena…"
                className={areaCls}
              />
            </Field>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 items-start">
              <div className="lg:col-span-2 space-y-1.5">
                <div className="text-[11px] font-medium text-slate-400">
                  Modelos locales ({models.length})
                </div>
                {loadingModels && models.length === 0 ? (
                  <div className="py-6 text-xs text-slate-400 flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin text-amber-500" /> Buscando modelos…
                  </div>
                ) : models.length === 0 ? (
                  <EmptyState variant="simple" text="No hay modelos de imagen en la carpeta de modelos (diffusion_models o checkpoints)." />
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {models.map((m) => {
                      const checked = selectedIds.includes(m.id)
                      return (
                        <button
                          key={m.id}
                          type="button"
                          role="checkbox"
                          aria-checked={checked}
                          onClick={() => toggleModel(m.id)}
                          className={`text-left p-2.5 rounded-lg border transition cursor-pointer flex items-start gap-2.5 ${
                            checked ? 'bg-amber-500/10 border-amber-500/50 text-slate-100' : 'bg-sunken border-white/10 text-slate-400 hover:border-white/20'
                          }`}
                        >
                          <span
                            className={`mt-0.5 w-4 h-4 rounded flex items-center justify-center border shrink-0 ${
                              checked ? 'bg-amber-500 border-amber-500 text-slate-950' : 'border-slate-600'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3" />}
                          </span>
                          <span className="min-w-0">
                            <span className="block text-xs font-semibold truncate">{m.name}</span>
                            <span className="block text-[10.5px] text-slate-400 truncate">
                              {m.size_gb} GB · {m.notes}
                            </span>
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>

              <div className="bg-sunken border border-white/8 rounded-xl px-3 pb-3 space-y-3">
                <SwitchRow
                  title="Ancla de estilo"
                  description={anchors.length > 0 ? `Usa la referencia aprobada (${anchors.join(', ')})` : 'Usa el estilo base por texto'}
                  checked={useAnchor}
                  onChange={setUseAnchor}
                />
                <button
                  onClick={lanzar}
                  disabled={launching || running || jobRunning || loadingModels || selectedIds.length === 0 || !prompt.trim()}
                  className={`${btnPrimary} w-full h-9`}
                >
                  {launching || running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                  {running ? 'Prueba en marcha…' : `Lanzar prueba (${plural(selectedIds.length, 'modelo', 'modelos')})`}
                </button>
                {jobRunning && <p className="text-[10.5px] text-amber-400">Hay un episodio produciéndose. Espera a que termine o detenlo para lanzar la prueba.</p>}
              </div>
            </div>
          </div>

          {actual ? (
            <RunDetail run={actual} onNotify={onNotify} onError={onError} onCharacterSaved={onCharacterSaved} />
          ) : (
            <EmptyState
              variant="simple"
              text="Elige un prompt y los modelos, y pulsa «Lanzar prueba»: aquí verás el progreso y los resultados. Las pruebas anteriores están en Historial."
            />
          )}
        </>
      )}

      {seccion === 'historial' && abierta && (
        <div className="space-y-3">
          <button onClick={cerrar} className={btnText}>
            <ArrowLeft className="w-4 h-4" /> Volver al historial
          </button>
          <RunDetail
            run={abierta}
            onNotify={onNotify}
            onError={onError}
            onCharacterSaved={onCharacterSaved}
            acciones={
              confirmarBorrar ? (
                <>
                  <span className="text-xs text-orange-400">
                    ¿Borrar la prueba{nImagenes ? ` y sus ${plural(nImagenes, 'imagen', 'imágenes')}` : ''}? No se puede deshacer; los personajes
                    guardados desde ella se quedan.
                  </span>
                  <button onClick={() => setConfirmarBorrar(false)} disabled={borrando} className={btnText}>
                    Cancelar
                  </button>
                  <button onClick={borrar} disabled={borrando} className={btnDanger}>
                    {borrando ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />} Borrar
                  </button>
                </>
              ) : (
                <button
                  onClick={() => setConfirmarBorrar(true)}
                  disabled={abierta.estado === 'en_curso'}
                  title={abierta.estado === 'en_curso' ? 'Espera a que termine para borrarla' : undefined}
                  className={btnDanger}
                >
                  <Trash2 className="w-3.5 h-3.5" /> Borrar prueba
                </button>
              )
            }
          />
        </div>
      )}

      {seccion === 'historial' && !abierta && (
        <div className="card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-xs">
              <thead>
                <tr className="h-12 bg-white/5 text-left text-slate-200">
                  <th className="px-4 font-semibold w-36">Fecha</th>
                  <th className="px-4 font-semibold min-w-[260px]">Prompt</th>
                  <th className="px-4 font-semibold w-64">Modelos</th>
                  <th className="px-4 font-semibold w-32">Proyecto</th>
                  <th className="px-4 font-semibold w-40">Resultado</th>
                  <th className="px-4 w-12">
                    <span className="sr-only">Abrir</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {!pagina && loadingHist ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                      <Loader2 className="w-4 h-4 animate-spin inline-block mr-2 text-amber-500" /> Cargando historial…
                    </td>
                  </tr>
                ) : filas.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                      Todavía no hay pruebas. Lanza la primera en «Nueva prueba».
                    </td>
                  </tr>
                ) : (
                  filas.map((p) => (
                    <tr
                      key={p.id}
                      onClick={() => abrir(p.id)}
                      className={`h-14 border-b border-white/6 last:border-0 hover:bg-white/8 cursor-pointer ${abriendo === p.id ? 'bg-white/5' : ''}`}
                    >
                      <td className="px-4 text-slate-200 tabular-nums whitespace-nowrap">{fmtFecha(p.created_at)}</td>
                      <td className="px-4 py-2 text-slate-300">
                        <div className="line-clamp-2" title={p.prompt}>
                          {p.prompt || <span className="italic text-slate-500">Sin prompt guardado</span>}
                        </div>
                      </td>
                      <td className="px-4 py-2">
                        <div className="flex flex-wrap gap-1">
                          {p.models.map((m, i) => (
                            <span key={i} className={`${chip} max-w-full border border-slate-600 text-slate-300 font-semibold`} title={m}>
                              <span className="truncate">{m}</span>
                            </span>
                          ))}
                        </div>
                      </td>
                      <td className="px-4 text-slate-400 truncate">{p.project_name || '—'}</td>
                      <td className="px-4 py-2">
                        <div className="flex flex-col items-start gap-1">
                          <span className="flex flex-wrap gap-1">
                            <EstadoChip estado={p.estado} />
                            <OrigenChip origen={p.origen} />
                          </span>
                          <span className="text-[11px] text-slate-400 tabular-nums">
                            {p.n_ok}/{p.n_total} con imagen{p.total_sec != null ? ` · ${fmtSeg(p.total_sec)}` : ''}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 text-right">
                        {abriendo === p.id ? (
                          <Loader2 className="w-4 h-4 animate-spin text-amber-500 inline-block" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-slate-400 inline-block" />
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          {pagina && pagina.total > 0 && (
            <div className="flex flex-wrap items-center justify-end gap-3 px-4 py-2.5 border-t border-white/8 text-[11px] text-slate-400">
              <span>Filas por página</span>
              <div className="w-[76px]">
                <Select
                  size="sm"
                  ariaLabel="Filas por página"
                  value={String(perPage)}
                  onChange={(v) => {
                    const n = Number(v)
                    setPerPage(n)
                    loadHist(1, n)
                  }}
                  options={[10, 20, 50].map((n) => ({ value: String(n), label: String(n) }))}
                />
              </div>
              <span className="tabular-nums">
                {desde}–{hasta} de {pagina.total}
              </span>
              <button
                className={iconBtn}
                aria-label="Página anterior"
                disabled={loadingHist || pagina.page <= 1}
                onClick={() => loadHist(pagina.page - 1, perPage)}
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                className={iconBtn}
                aria-label="Página siguiente"
                disabled={loadingHist || pagina.page >= pagina.pages}
                onClick={() => loadHist(pagina.page + 1, perPage)}
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
