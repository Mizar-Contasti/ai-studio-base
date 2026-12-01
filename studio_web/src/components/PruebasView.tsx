// Pruebas (Pruebas > Pruebas): eliges un modelo instalado, escribes el prompt (o lo tomas de una plantilla) y ves el
// resultado, con su historial. Una pestaña por tipo:
//   Imagen: una prueba del Benchmark con un solo modelo; su historial va aparte (sección «pruebas», por proyecto).
//   Voz:    un clip con una voz del proyecto (Qwen3-TTS); se guarda en pruebas\voz, no en la Biblioteca de Audio.
//   Video:  una imagen del proyecto + prompt -> Wan 2.2 I2V, en segundo plano (studio_pruebas.py).
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Clock, Film, Image as ImageIcon, Loader2, Mic, Play, RefreshCw, Sparkles, Trash2 } from 'lucide-react'
import {
  api,
  type BenchmarkModel,
  type BenchmarkRun,
  type BenchmarkSummary,
  type LoraSourceGroup,
  type Phrase,
  type PromptTemplate,
  type VideoPrueba,
  type VoiceClip,
  type VoiceItem,
} from '../api'
import { PageActions, PageTabs } from './ui/PageChrome'
import { Select } from './ui/Select'
import { LazyImg } from './ui/LazyImg'
import { EmptyState } from './ui/EmptyState'
import { Field, SwitchRow, areaCls, btnGhost, btnPrimary } from './ui/controls'
import { ResultCard, fmtFecha, fmtSeg, useSeguirPrueba } from './ModelBenchmarkView'

type Tipo = 'imagen' | 'voz' | 'video'

interface Common {
  projectId: string
  jobRunning: boolean
  onNotify: (msg: string) => void
  onError: (err: unknown) => void
}

const panelTitle = 'text-[11px] font-semibold uppercase tracking-wide text-slate-400'
const chip = 'inline-flex items-center gap-1 rounded-full h-5 px-2 text-[10px] font-bold whitespace-nowrap'

/** Desplegable que rellena el prompt con una plantilla del proyecto (y vuelve a quedar vacío). */
function PlantillaPicker<T extends { id: string; titulo: string; sistema?: boolean }>({
  items,
  onPick,
  vacio,
  hint,
}: {
  items: T[]
  onPick: (t: T) => void
  vacio: string
  hint?: (t: T) => string
}) {
  return (
    <Select
      value=""
      onChange={(id) => {
        const t = items.find((x) => x.id === id)
        if (t) onPick(t)
      }}
      options={items.map((t) => ({ value: t.id, label: t.titulo || '(sin título)', hint: hint?.(t), group: items.some((x) => x.sistema) ? (t.sistema ? 'Del sistema' : 'Del proyecto') : undefined }))}
      placeholder={items.length ? 'Usar una plantilla…' : vacio}
      disabled={!items.length}
      ariaLabel="Plantilla"
    />
  )
}

/** Botón de borrar en dos pasos (primero pregunta), para las miniaturas del historial. */
function BorrarMini({ armado, onArmar, onBorrar, disabled }: { armado: boolean; onArmar: () => void; onBorrar: () => void; disabled?: boolean }) {
  return armado ? (
    <button
      type="button"
      className="absolute top-1.5 right-1.5 z-10 h-6 px-2 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[10px] font-bold cursor-pointer"
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation()
        onBorrar()
      }}
    >
      ¿Borrar?
    </button>
  ) : (
    <button
      type="button"
      title="Borrar"
      aria-label="Borrar"
      className="absolute top-1.5 right-1.5 z-10 w-6 h-6 rounded-md bg-black/60 text-slate-200 hover:text-rose-400 opacity-0 group-hover:opacity-100 focus:opacity-100 flex items-center justify-center cursor-pointer"
      onClick={(e) => {
        e.stopPropagation()
        onArmar()
      }}
    >
      <Trash2 className="w-3.5 h-3.5" />
    </button>
  )
}

/** Segundos desde una fecha «YYYY-MM-DD HH:MM:SS», refrescados cada segundo mientras `activo`. */
function useTranscurrido(desde: string | undefined, activo: boolean) {
  const [ahora, setAhora] = useState(() => Date.now())
  useEffect(() => {
    if (!activo) return
    const t = window.setInterval(() => setAhora(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [activo])
  if (!desde) return null
  const t0 = new Date(desde.replace(' ', 'T')).getTime()
  return Number.isNaN(t0) ? null : Math.max(0, Math.round((ahora - t0) / 1000))
}

// ------------------------------------------------------------------------------------------------ Imagen
function PruebaImagen({ projectId, jobRunning, onNotify, onError, onCharacterSaved }: Common & { onCharacterSaved: () => void }) {
  const [models, setModels] = useState<BenchmarkModel[] | null>(null)
  const [modelo, setModelo] = useState('')
  const [plantillas, setPlantillas] = useState<PromptTemplate[]>([])
  const [prompt, setPrompt] = useState('')
  const [negativo, setNegativo] = useState('')
  const [ancla, setAncla] = useState(false)
  const [lanzando, setLanzando] = useState(false)
  const [actual, setActual] = useState<BenchmarkRun | null>(null)
  const [hist, setHist] = useState<BenchmarkSummary[] | null>(null)
  const [armado, setArmado] = useState<string | null>(null)
  const [borrando, setBorrando] = useState(false)

  const loadHist = useCallback(async () => {
    try {
      const d = await api.listBenchmarkTests(1, 24, { seccion: 'pruebas', proyecto: projectId })
      setHist(d.pruebas)
      return d
    } catch (e) {
      onError(e)
    }
  }, [projectId, onError])

  useEffect(() => {
    api
      .listBenchmarkModels()
      .then((d) => {
        setModels(d.models)
        setModelo((m) => m || (d.models.find((x) => x.engine === 'qwen_image') || d.models[0])?.id || '')
      })
      .catch(onError)
    api
      .listTemplates(projectId, 'personaje')
      .then((d) => setPlantillas([...d.plantillas, ...(d.sistema || [])]))
      .catch(() => setPlantillas([]))
    loadHist().then(async (d) => {
      if (!d?.en_curso) return
      const { prueba } = await api.getBenchmarkTest(d.en_curso)
      if (prueba.seccion === 'pruebas' && prueba.project_id === projectId) setActual((a) => a || prueba)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  useSeguirPrueba(
    actual,
    (r) => {
      setActual(r)
      if (r.estado !== 'en_curso') {
        loadHist()
        onNotify(r.results[0]?.ok ? 'Imagen lista' : 'La prueba terminó sin imagen')
      }
    },
    onError,
  )

  const m = models?.find((x) => x.id === modelo)
  const running = actual?.estado === 'en_curso'
  const lanzar = async () => {
    if (!prompt.trim() || !modelo) return
    setLanzando(true)
    try {
      const r = await api.runBenchmark({
        prompt: prompt.trim(),
        negative_prompt: negativo.trim(),
        model_ids: [modelo],
        use_style_anchor: Boolean(m?.supports_ref && ancla),
        project_id: projectId,
        seccion: 'pruebas',
      })
      setActual(r.prueba)
      loadHist()
    } catch (e) {
      onError(e)
    } finally {
      setLanzando(false)
    }
  }

  const abrir = async (id: string) => {
    try {
      setActual((await api.getBenchmarkTest(id)).prueba)
    } catch (e) {
      onError(e)
    }
  }

  const borrar = async (id: string) => {
    setBorrando(true)
    try {
      await api.deleteBenchmarkTest(id)
      if (actual?.id === id) setActual(null)
      setArmado(null)
      loadHist()
    } catch (e) {
      onError(e)
    } finally {
      setBorrando(false)
    }
  }

  const r = actual?.results[0]
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
        <div className="card p-4 space-y-5">
          <div className={panelTitle}>Nueva prueba</div>
          <Field label="Modelo">
            <Select
              value={modelo}
              onChange={setModelo}
              options={(models || []).map((x) => ({ value: x.id, label: x.name, hint: `${x.size_gb} GB` }))}
              placeholder={models === null ? 'Buscando modelos…' : 'No hay modelos de imagen'}
              ariaLabel="Modelo"
            />
          </Field>
          {m?.notes && <p className="-mt-3 pl-3.5 text-[10.5px] text-slate-400">{m.notes}</p>}
          <Field label="Plantilla de personaje">
            <PlantillaPicker
              items={plantillas}
              vacio="Sin plantillas (Personajes › Plantillas)"
              onPick={(t) => {
                setPrompt(t.prompt)
                setNegativo(t.negativo || '')
              }}
            />
          </Field>
          <Field label="Prompt" required hint="Mejor en inglés.">
            <textarea rows={5} className={areaCls} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Describe el personaje o la escena…" />
          </Field>
          <Field label="Prompt negativo (opcional)">
            <textarea rows={2} className={areaCls} value={negativo} onChange={(e) => setNegativo(e.target.value)} />
          </Field>
          {m?.supports_ref && (
            <SwitchRow
              title="Ancla de estilo"
              description="Añade las imágenes de referencia de estilo aprobadas"
              checked={ancla}
              onChange={setAncla}
            />
          )}
          <button className={`${btnPrimary} w-full h-9`} disabled={lanzando || running || jobRunning || !modelo || !prompt.trim()} onClick={lanzar}>
            {lanzando || running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            {running ? 'Generando…' : 'Generar imagen'}
          </button>
          {jobRunning && <p className="text-[11px] text-orange-400">Hay una producción de episodios en marcha: espera a que termine.</p>}
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-2 min-h-5">
            <span className={panelTitle}>Resultado</span>
            {actual && <span className="text-[11px] text-slate-400 tabular-nums">· {fmtFecha(actual.created_at)}</span>}
          </div>
          {!actual ? (
            <EmptyState variant="simple" text="Elige un modelo, escribe el prompt y genera: el resultado aparece aquí." />
          ) : r ? (
            <ResultCard r={r} prompt={actual.prompt} onNotify={onNotify} onError={onError} onCharacterSaved={onCharacterSaved} />
          ) : (
            <div className="bg-sunken border border-dashed border-white/12 rounded-xl overflow-hidden">
              <div className="px-3 py-2 border-b border-white/6 text-xs font-semibold text-slate-300 truncate">{actual.models[0]?.name}</div>
              <div className="aspect-[3/4] flex flex-col items-center justify-center gap-2 text-xs text-slate-400 p-6 text-center">
                {running ? (
                  <>
                    <Loader2 className="w-6 h-6 animate-spin text-amber-500" />
                    {actual.actual && actual.actual !== actual.models[0]?.name ? actual.actual : 'Generando…'}
                  </>
                ) : (
                  <span className="text-orange-400">{actual.error || (actual.estado === 'interrumpida' ? 'Se cortó a mitad (se reinició el servidor)' : 'Sin resultado')}</span>
                )}
              </div>
            </div>
          )}
          {actual?.prompt && r && <p className="text-[11px] text-slate-400 line-clamp-3 select-text">{actual.prompt}</p>}
        </div>
      </div>

      <div className="card p-4 space-y-3">
        <div className="flex items-center gap-2">
          <span className={panelTitle}>Historial</span>
          {hist && <span className="text-[11px] text-slate-500 tabular-nums">{hist.length}</span>}
        </div>
        {hist === null ? (
          <div className="py-6 text-center">
            <Loader2 className="w-5 h-5 animate-spin text-slate-500 mx-auto" />
          </div>
        ) : hist.length === 0 ? (
          <p className="text-xs text-slate-400">Aún no hay pruebas de imagen en este proyecto.</p>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 2xl:grid-cols-8 gap-2.5">
            {hist.map((h) => (
              <div
                key={h.id}
                role="button"
                tabIndex={0}
                onClick={() => abrir(h.id)}
                onKeyDown={(e) => e.key === 'Enter' && abrir(h.id)}
                onMouseLeave={() => armado === h.id && setArmado(null)}
                className={`group relative rounded-lg overflow-hidden border bg-sunken cursor-pointer transition ${
                  actual?.id === h.id ? 'border-amber-500 ring-1 ring-amber-500/40' : 'border-white/10 hover:border-white/25'
                }`}
              >
                <div className="relative aspect-[3/4] bg-black/30">
                  {h.portada_url ? (
                    <LazyImg src={h.portada_url} alt={h.models[0] || 'Prueba'} />
                  ) : (
                    <span className="absolute inset-0 flex items-center justify-center text-slate-500">
                      {h.estado === 'en_curso' ? <Loader2 className="w-5 h-5 animate-spin text-amber-500" /> : <ImageIcon className="w-5 h-5" />}
                    </span>
                  )}
                </div>
                {h.estado !== 'en_curso' && (
                  <BorrarMini armado={armado === h.id} onArmar={() => setArmado(h.id)} onBorrar={() => borrar(h.id)} disabled={borrando} />
                )}
                <div className="px-2 py-1.5 leading-tight">
                  <div className="text-[10.5px] font-semibold text-slate-200 truncate">{h.models[0] || '—'}</div>
                  <div className="text-[10px] text-slate-500 tabular-nums truncate">
                    {fmtFecha(h.created_at)}
                    {h.total_sec != null ? ` · ${fmtSeg(h.total_sec)}` : ''}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ Voz
function PruebaVoz({ projectId, onNotify, onError }: Common) {
  const [voces, setVoces] = useState<VoiceItem[] | null>(null)
  const [voz, setVoz] = useState('')
  const [frases, setFrases] = useState<Phrase[]>([])
  const [texto, setTexto] = useState('')
  const [idioma, setIdioma] = useState<'es' | 'en'>('es')
  const [velocidad, setVelocidad] = useState(1)
  const [tono, setTono] = useState(0)
  const [generando, setGenerando] = useState(false)
  const [clips, setClips] = useState<VoiceClip[] | null>(null)
  const [actual, setActual] = useState<VoiceClip | null>(null)
  const [armado, setArmado] = useState<string | null>(null)

  const loadClips = useCallback(async () => {
    try {
      setClips((await api.listClips(projectId, true)).clips)
    } catch (e) {
      onError(e)
    }
  }, [projectId, onError])

  useEffect(() => {
    api
      .listVoices(projectId)
      .then((d) => {
        setVoces(d.voices)
        setVoz((v) => v || d.voices[0]?.slug || '')
      })
      .catch(onError)
    api
      .listPhrases(projectId)
      .then((d) => setFrases(d.frases))
      .catch(() => setFrases([]))
    loadClips()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  const generar = async () => {
    if (!texto.trim() || !voz) return
    setGenerando(true)
    try {
      const r = await api.makeClip(projectId, { texto: texto.trim(), idioma, voz, velocidad, tono, prueba: true })
      setActual(r.clip)
      setClips((xs) => [r.clip, ...(xs || [])])
      onNotify('Audio listo')
    } catch (e) {
      onError(e)
    } finally {
      setGenerando(false)
    }
  }

  const borrar = async (c: VoiceClip) => {
    try {
      await api.deleteClip(projectId, c.archivo, true)
      setClips((xs) => (xs || []).filter((x) => x.archivo !== c.archivo))
      if (actual?.archivo === c.archivo) setActual(null)
      setArmado(null)
    } catch (e) {
      onError(e)
    }
  }

  const v = voces?.find((x) => x.slug === voz)
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
        <div className="card p-4 space-y-5">
          <div className={panelTitle}>Nueva prueba</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Modelo">
              <Select value="qwen3-tts-base" onChange={() => {}} options={[{ value: 'qwen3-tts-base', label: 'Qwen3-TTS 1.7B Base', hint: 'clonación' }]} ariaLabel="Modelo" />
            </Field>
            <Field label="Voz">
              <Select
                value={voz}
                onChange={setVoz}
                options={(voces || []).map((x) => ({ value: x.slug, label: x.nombre, hint: [x.genero, x.idioma].filter(Boolean).join(' · ') }))}
                placeholder={voces === null ? 'Cargando voces…' : 'Este proyecto no tiene voces'}
                ariaLabel="Voz"
              />
            </Field>
          </div>
          {voces && voces.length === 0 && (
            <p className="-mt-2 text-[11px] text-slate-400">Crea o clona una voz en Personajes para probarla aquí.</p>
          )}
          {v?.audio_url && <audio controls preload="none" src={v.audio_url} className="w-full h-9 -mt-1" aria-label={`Referencia de ${v.nombre}`} />}
          <Field label="Plantilla de audio">
            <PlantillaPicker
              items={frases}
              vacio="Sin plantillas (Audio › Plantillas)"
              hint={(f) => (f.idioma === 'en' ? 'inglés' : 'español')}
              onPick={(f) => {
                setTexto(f.texto)
                setIdioma(f.idioma)
              }}
            />
          </Field>
          <Field label="Texto" required>
            <textarea rows={4} className={areaCls} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Lo que dirá la voz…" />
          </Field>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 items-end">
            <Field label="Idioma">
              <Select
                value={idioma}
                onChange={(x) => setIdioma(x as 'es' | 'en')}
                options={[
                  { value: 'es', label: 'Español' },
                  { value: 'en', label: 'Inglés' },
                ]}
                ariaLabel="Idioma"
              />
            </Field>
            <label className="block">
              <span className="flex justify-between text-[11px] font-semibold text-slate-400">
                Velocidad <span className="tabular-nums text-amber-500">{velocidad.toFixed(2)}</span>
              </span>
              <input type="range" min={0.6} max={1.5} step={0.02} value={velocidad} onChange={(e) => setVelocidad(+e.target.value)} className="w-full accent-amber-500" />
            </label>
            <label className="block">
              <span className="flex justify-between text-[11px] font-semibold text-slate-400">
                Tono{' '}
                <span className="tabular-nums text-amber-500">
                  {tono > 0 ? '+' : ''}
                  {tono.toFixed(1)} st
                </span>
              </span>
              <input type="range" min={-6} max={6} step={0.5} value={tono} onChange={(e) => setTono(+e.target.value)} className="w-full accent-amber-500" />
            </label>
          </div>
          <button className={`${btnPrimary} w-full h-9`} disabled={generando || !voz || !texto.trim()} onClick={generar}>
            {generando ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            {generando ? 'Generando…' : 'Generar audio'}
          </button>
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-2 min-h-5">
            <span className={panelTitle}>Resultado</span>
          </div>
          {generando ? (
            <div className="card p-6 flex items-center justify-center gap-2 text-xs text-slate-400">
              <Loader2 className="w-5 h-5 animate-spin text-amber-500" /> Generando con {v?.nombre || 'la voz'}…
            </div>
          ) : actual ? (
            <ClipCard c={actual} grande />
          ) : (
            <EmptyState variant="simple" text="Elige una voz, escribe el texto y genera: el audio aparece aquí. Las pruebas no se guardan en la Biblioteca." />
          )}
        </div>
      </div>

      <div className="card p-4 space-y-3">
        <div className="flex items-center gap-2">
          <span className={panelTitle}>Historial</span>
          {clips && <span className="text-[11px] text-slate-500 tabular-nums">{clips.length}</span>}
        </div>
        {clips === null ? (
          <div className="py-6 text-center">
            <Loader2 className="w-5 h-5 animate-spin text-slate-500 mx-auto" />
          </div>
        ) : clips.length === 0 ? (
          <p className="text-xs text-slate-400">Aún no hay pruebas de voz en este proyecto.</p>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
            {clips.map((c) => (
              <div key={c.archivo} className="group relative" onMouseLeave={() => armado === c.archivo && setArmado(null)}>
                <ClipCard c={c} activo={actual?.archivo === c.archivo} />
                <BorrarMini armado={armado === c.archivo} onArmar={() => setArmado(c.archivo)} onBorrar={() => borrar(c)} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function ClipCard({ c, grande, activo }: { c: VoiceClip; grande?: boolean; activo?: boolean }) {
  return (
    <div className="card p-3 space-y-2" data-active={activo || undefined}>
      <div className="flex items-center gap-2 pr-8 text-[11px] text-slate-400 tabular-nums">
        <span className="font-semibold text-slate-200 truncate">{c.voz_nombre || c.voz}</span>
        <span>· {c.idioma === 'en' ? 'inglés' : 'español'}</span>
        <span>· {c.duracion.toLocaleString('es', { maximumFractionDigits: 1 })} s</span>
        <span className="hidden sm:inline">· generado en {fmtSeg(c.gen_sec)}</span>
        <span className="ml-auto shrink-0">{fmtFecha(c.creado)}</span>
      </div>
      <p className={`text-xs text-slate-300 select-text ${grande ? '' : 'line-clamp-2'}`}>{c.texto}</p>
      {c.url && <audio controls preload={grande ? 'auto' : 'none'} src={c.url} className="w-full h-9" />}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ Video
function PruebaVideo({ projectId, jobRunning, onNotify, onError }: Common) {
  const [grupos, setGrupos] = useState<LoraSourceGroup[] | null>(null)
  const [fuente, setFuente] = useState('')
  const [archivo, setArchivo] = useState('')
  const [plantillas, setPlantillas] = useState<PromptTemplate[]>([])
  const [prompt, setPrompt] = useState('')
  const [negativo, setNegativo] = useState('')
  const [duracion, setDuracion] = useState(81)
  const [duraciones, setDuraciones] = useState<{ frames: number; texto: string }[]>([{ frames: 81, texto: '4 s' }])
  const [pruebas, setPruebas] = useState<VideoPrueba[] | null>(null)
  const [actual, setActual] = useState<VideoPrueba | null>(null)
  const [lanzando, setLanzando] = useState(false)
  const [armado, setArmado] = useState<string | null>(null)
  const cb = useRef({ onError, onNotify })
  useEffect(() => {
    cb.current = { onError, onNotify }
  })

  const loadPruebas = useCallback(async () => {
    try {
      const d = await api.listVideoPruebas(projectId)
      setPruebas(d.pruebas)
      setDuraciones(d.duraciones)
      return d
    } catch (e) {
      onError(e)
    }
  }, [projectId, onError])

  useEffect(() => {
    api
      .loraSources(projectId)
      .then((d) => {
        setGrupos(d.grupos)
        const g = d.grupos[0]
        if (g) {
          setFuente(g.fuente)
          setArchivo((g.imagenes.find((i) => i.master) || g.imagenes[0])?.archivo || '')
        }
      })
      .catch((e) => {
        setGrupos([])
        onError(e)
      })
    api
      .listTemplates(projectId, 'video')
      .then((d) => setPlantillas([...d.plantillas, ...(d.sistema || [])]))
      .catch(() => setPlantillas([]))
    loadPruebas().then((d) => {
      const enCurso = d?.pruebas.find((p) => p.id === d.en_curso)
      if (enCurso) setActual((a) => a || enCurso)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  // Mientras la prueba siga en marcha, se vuelve a pedir cada 3 s
  const idEnCurso = actual?.estado === 'en_curso' ? actual.id : null
  useEffect(() => {
    if (!idEnCurso) return
    let vivo = true
    let fallos = 0
    let t = 0
    const tick = async () => {
      try {
        const { prueba } = await api.getVideoPrueba(projectId, idEnCurso)
        fallos = 0
        if (!vivo) return
        setActual(prueba)
        if (prueba.estado !== 'en_curso') {
          loadPruebas()
          cb.current.onNotify(prueba.estado === 'terminada' ? 'Video listo' : 'La prueba de video terminó con error')
          return
        }
      } catch (e) {
        if (!vivo) return
        if (++fallos >= 5) {
          cb.current.onError(e)
          return
        }
      }
      t = window.setTimeout(tick, 3000)
    }
    t = window.setTimeout(tick, 3000)
    return () => {
      vivo = false
      window.clearTimeout(t)
    }
  }, [idEnCurso, projectId, loadPruebas])

  const running = actual?.estado === 'en_curso'
  const otraEnCurso = Boolean(pruebas?.some((p) => p.estado === 'en_curso'))
  const segundos = useTranscurrido(actual?.creado, running)

  const lanzar = async () => {
    if (!prompt.trim() || !fuente || !archivo) return
    setLanzando(true)
    try {
      const r = await api.runVideoPrueba(projectId, { fuente, archivo, prompt: prompt.trim(), negativo: negativo.trim(), duracion })
      setActual(r.prueba)
      loadPruebas()
    } catch (e) {
      onError(e)
    } finally {
      setLanzando(false)
    }
  }

  const borrar = async (p: VideoPrueba) => {
    try {
      await api.deleteVideoPrueba(projectId, p.id)
      setPruebas((xs) => (xs || []).filter((x) => x.id !== p.id))
      if (actual?.id === p.id) setActual(null)
      setArmado(null)
    } catch (e) {
      onError(e)
    }
  }

  const grupo = grupos?.find((g) => g.fuente === fuente)
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4 items-start">
        <div className="card p-4 space-y-5">
          <div className={panelTitle}>Nueva prueba</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Modelo">
              <Select value="wan22" onChange={() => {}} options={[{ value: 'wan22', label: 'Wan 2.2 I2V 14B', hint: 'imagen a video' }]} ariaLabel="Modelo" />
            </Field>
            <Field label="Duración">
              <Select
                value={String(duracion)}
                onChange={(x) => setDuracion(+x)}
                options={duraciones.map((d) => ({ value: String(d.frames), label: d.texto, hint: `${d.frames} fotogramas` }))}
                ariaLabel="Duración"
              />
            </Field>
          </div>
          <div className="space-y-2">
            <Field label="Imagen de inicio">
              <Select
                value={fuente}
                onChange={(f) => {
                  setFuente(f)
                  const g = grupos?.find((x) => x.fuente === f)
                  setArchivo((g?.imagenes.find((i) => i.master) || g?.imagenes[0])?.archivo || '')
                }}
                options={(grupos || []).map((g) => ({ value: g.fuente, label: g.nombre, hint: `${g.imagenes.length}` }))}
                placeholder={grupos === null ? 'Cargando imágenes…' : 'Este proyecto aún no tiene imágenes'}
                ariaLabel="Grupo de imágenes"
              />
            </Field>
            {grupo && (
              <div className="grid grid-cols-5 sm:grid-cols-7 gap-1.5 max-h-48 overflow-y-auto pr-1">
                {grupo.imagenes.map((img) => (
                  <button
                    key={img.archivo}
                    type="button"
                    title={img.archivo}
                    onClick={() => setArchivo(img.archivo)}
                    className={`relative aspect-[3/4] rounded-md overflow-hidden border cursor-pointer transition ${
                      archivo === img.archivo ? 'border-amber-500 ring-2 ring-amber-500/40' : 'border-white/10 hover:border-white/30'
                    }`}
                  >
                    {img.url && <LazyImg src={img.url} alt={img.archivo} />}
                  </button>
                ))}
              </div>
            )}
            {grupos && grupos.length === 0 && (
              <p className="text-[11px] text-slate-400">Crea personajes o genera imágenes en el proyecto para animarlas aquí.</p>
            )}
          </div>
          <Field label="Plantilla de video">
            <PlantillaPicker
              items={plantillas}
              vacio="Sin plantillas (Video › Plantillas)"
              onPick={(t) => {
                setPrompt(t.prompt)
                setNegativo(t.negativo || '')
              }}
            />
          </Field>
          <Field label="Prompt del movimiento" required hint="Mejor en inglés: qué se mueve y cómo se mueve la cámara.">
            <textarea
              rows={4}
              className={areaCls}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Ej: gentle slow camera push-in, the character blinks and turns its head…"
            />
          </Field>
          <Field label="Prompt negativo (opcional)">
            <textarea rows={2} className={areaCls} value={negativo} onChange={(e) => setNegativo(e.target.value)} />
          </Field>
          <button
            className={`${btnPrimary} w-full h-9`}
            disabled={lanzando || running || otraEnCurso || jobRunning || !archivo || !prompt.trim()}
            onClick={lanzar}
          >
            {lanzando || running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            {running || otraEnCurso ? 'Generando video…' : 'Generar video'}
          </button>
          <p className="text-[11px] text-slate-400">Tarda unos minutos y corre en segundo plano: puedes salir de esta página y volver.</p>
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-2 min-h-5">
            <span className={panelTitle}>Resultado</span>
            {actual && <span className="text-[11px] text-slate-400 tabular-nums">· {fmtFecha(actual.creado)}</span>}
          </div>
          {!actual ? (
            <EmptyState variant="simple" text="Elige una imagen, describe el movimiento y genera: el video aparece aquí." />
          ) : (
            <div className="card p-3 space-y-2.5">
              <div className="relative aspect-[9/16] max-h-[640px] mx-auto rounded-lg overflow-hidden bg-black">
                {actual.video_url ? (
                  <video
                    key={actual.id}
                    controls
                    playsInline
                    loop
                    poster={actual.imagen_url || undefined}
                    src={actual.video_url}
                    className="absolute inset-0 w-full h-full object-contain"
                  />
                ) : (
                  <>
                    {actual.imagen_url && <LazyImg src={actual.imagen_url} alt="Imagen de inicio" fit="contain" imgClassName="opacity-40" />}
                    <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-slate-200 p-6 text-center">
                      {running ? (
                        <>
                          <Loader2 className="w-7 h-7 animate-spin text-amber-500" />
                          {actual.fase || 'Generando…'}
                          {segundos != null && <span className="tabular-nums text-slate-400">{fmtSeg(segundos)}</span>}
                        </>
                      ) : (
                        <span className="text-orange-400">{actual.error || (actual.estado === 'interrumpida' ? 'Se cortó a mitad (se reinició el servidor)' : 'Sin video')}</span>
                      )}
                    </span>
                  </>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-400 tabular-nums">
                <span className="font-semibold text-slate-200">{actual.segundos}</span>
                {actual.gen_sec != null && (
                  <span className="inline-flex items-center gap-1">
                    · <Clock className="w-3 h-3 text-amber-500" /> {fmtSeg(actual.gen_sec)}
                  </span>
                )}
                {actual.semilla != null && <span>· seed {actual.semilla}</span>}
                {actual.mb != null && <span>· {actual.mb} MB</span>}
              </div>
              <p className="text-[11px] text-slate-400 line-clamp-3 select-text">{actual.prompt}</p>
            </div>
          )}
        </div>
      </div>

      <div className="card p-4 space-y-3">
        <div className="flex items-center gap-2">
          <span className={panelTitle}>Historial</span>
          {pruebas && <span className="text-[11px] text-slate-500 tabular-nums">{pruebas.length}</span>}
        </div>
        {pruebas === null ? (
          <div className="py-6 text-center">
            <Loader2 className="w-5 h-5 animate-spin text-slate-500 mx-auto" />
          </div>
        ) : pruebas.length === 0 ? (
          <p className="text-xs text-slate-400">Aún no hay pruebas de video en este proyecto.</p>
        ) : (
          <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 2xl:grid-cols-8 gap-2.5">
            {pruebas.map((p) => (
              <div
                key={p.id}
                role="button"
                tabIndex={0}
                onClick={() => setActual(p)}
                onKeyDown={(e) => e.key === 'Enter' && setActual(p)}
                onMouseLeave={() => armado === p.id && setArmado(null)}
                className={`group relative rounded-lg overflow-hidden border bg-sunken cursor-pointer transition ${
                  actual?.id === p.id ? 'border-amber-500 ring-1 ring-amber-500/40' : 'border-white/10 hover:border-white/25'
                }`}
              >
                <div className="relative aspect-[9/16] bg-black/30">
                  {p.imagen_url && <LazyImg src={p.imagen_url} alt={p.archivo} />}
                  <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
                    {p.estado === 'en_curso' ? (
                      <Loader2 className="w-6 h-6 animate-spin text-amber-500" />
                    ) : p.video_url ? (
                      <span className="w-8 h-8 rounded-full bg-black/60 flex items-center justify-center">
                        <Play className="w-4 h-4 text-white" />
                      </span>
                    ) : (
                      <span className={`${chip} bg-orange-500 text-black/87`}>{p.estado === 'interrumpida' ? 'Cortada' : 'Error'}</span>
                    )}
                  </span>
                </div>
                {p.estado !== 'en_curso' && <BorrarMini armado={armado === p.id} onArmar={() => setArmado(p.id)} onBorrar={() => borrar(p)} />}
                <div className="px-2 py-1.5 leading-tight">
                  <div className="text-[10.5px] font-semibold text-slate-200 truncate">{p.segundos}</div>
                  <div className="text-[10px] text-slate-500 tabular-nums truncate">{fmtFecha(p.creado)}</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ vista
export function PruebasView({
  projectId,
  tab,
  onTabChange,
  imagen,
  voz,
  video,
  jobRunning,
  onNotify,
  onError,
  onCharacterSaved,
}: Common & {
  tab?: string
  onTabChange: (tab: string) => void
  imagen: boolean
  voz: boolean
  video: boolean
  onCharacterSaved: () => void
}) {
  const tipos: { key: Tipo; label: string; icon: React.ReactNode }[] = [
    ...(imagen ? [{ key: 'imagen' as const, label: 'Imagen', icon: <ImageIcon /> }] : []),
    ...(voz ? [{ key: 'voz' as const, label: 'Voz', icon: <Mic /> }] : []),
    ...(video ? [{ key: 'video' as const, label: 'Video', icon: <Film /> }] : []),
  ]
  const tipo = (tipos.find((t) => t.key === tab) || tipos[0])?.key
  const [recarga, setRecarga] = useState(0)
  if (!tipo)
    return <EmptyState icon={<Sparkles />} title="Sin secciones para probar" text="Activa Imagen, Audio o Video en los ajustes del proyecto (engranaje)." />
  const common = { projectId, jobRunning, onNotify, onError }
  return (
    <>
      <PageTabs label="Pruebas" active={tipo} onChange={(k) => onTabChange(k === tipos[0].key ? '' : k)} tabs={tipos} />
      <PageActions>
        <button className={btnGhost} onClick={() => setRecarga((n) => n + 1)}>
          <RefreshCw className="w-3.5 h-3.5" /> Recargar
        </button>
      </PageActions>
      {tipo === 'imagen' && <PruebaImagen key={`${projectId}-${recarga}`} {...common} onCharacterSaved={onCharacterSaved} />}
      {tipo === 'voz' && <PruebaVoz key={`${projectId}-${recarga}`} {...common} />}
      {tipo === 'video' && <PruebaVideo key={`${projectId}-${recarga}`} {...common} />}
    </>
  )
}
