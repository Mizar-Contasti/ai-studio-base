// Modelos (Pruebas > Modelos): lo que hay instalado, por tipo, y «Agregar modelo» desde Hugging Face, Civitai o la
// ruta de un archivo de este equipo. La descarga corre en el servidor, en segundo plano, y nunca pisa un archivo que ya
// esté (studio_pruebas.py). Antes de descargar se ve la licencia del modelo.
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, Box, CheckCircle2, Download, ExternalLink, FolderInput, HardDrive, Image as ImageIcon, Layers, Loader2, Mic, Plus, RefreshCw, Search, Sparkles, Video, X } from 'lucide-react'
import { api, type ModeloDescarga, type ModeloRevision, type ModeloTipo, type ModelosInstalados } from '../api'
import { PageActions, PageTabs } from './ui/PageChrome'
import { Modal } from './ui/Modal'
import { Select } from './ui/Select'
import { EmptyState } from './ui/EmptyState'
import { Field, btnGhost, btnOutline, btnPrimary, btnText, inputCls } from './ui/controls'
import { fmtFecha, fmtSeg } from './ModelBenchmarkView'

const ICONOS: Record<ModeloTipo, React.ReactNode> = {
  imagen: <ImageIcon />,
  video: <Video />,
  voz: <Mic />,
  lora: <Sparkles />,
  componente: <Layers />,
}
const chip = 'inline-flex items-center gap-1 rounded-full h-5 px-2 text-[10px] font-bold whitespace-nowrap'
const FUENTES: Record<string, string> = { huggingface: 'Hugging Face', civitai: 'Civitai', local: 'Este equipo' }
const noComercial = (lic?: string | null) => Boolean(lic && /non[-_ ]?commercial|research|noncommercial|\bnc\b|uso comercial: none/i.test(lic))
const gb = (n?: number | null) => (n == null ? '—' : `${n.toLocaleString('es', { maximumFractionDigits: 2 })} GB`)

function EstadoDescarga({ d }: { d: ModeloDescarga }) {
  const map: Record<ModeloDescarga['estado'], [string, string]> = {
    en_curso: ['bg-amber-500 text-black/87', d.fase || 'Descargando'],
    terminada: ['bg-emerald-500 text-black/87', 'Lista'],
    error: ['bg-orange-500 text-black/87', 'Error'],
    cancelada: ['bg-white/12 text-slate-200', 'Cancelada'],
    interrumpida: ['bg-orange-500 text-black/87', 'Cortada'],
  }
  const [cls, txt] = map[d.estado]
  return <span className={`${chip} ${cls}`}>{txt}</span>
}

function FilaDescarga({ d, onQuitar }: { d: ModeloDescarga; onQuitar: () => void }) {
  const pct = d.bytes_total ? Math.min(100, (d.bytes / d.bytes_total) * 100) : null
  const restante = d.estado === 'en_curso' && d.bytes_total && d.mb_s ? (d.bytes_total - d.bytes) / 1048576 / d.mb_s : null
  return (
    <div className="py-3 border-b border-white/6 last:border-0 space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <EstadoDescarga d={d} />
        <span className="text-xs font-semibold text-slate-100 truncate max-w-[50%]" title={d.nombre}>
          {d.nombre}
        </span>
        <span className="text-[11px] text-slate-400">
          → {d.carpeta} · {FUENTES[d.fuente] || d.fuente}
        </span>
        {noComercial(d.licencia) && <span className={`${chip} bg-orange-500/15 text-orange-400`}>No comercial</span>}
        <span className="ml-auto flex items-center gap-2 text-[11px] text-slate-400 tabular-nums">
          {d.estado === 'en_curso' ? (
            <>
              {gb(d.bytes / 1024 ** 3)}
              {d.bytes_total ? ` de ${gb(d.bytes_total / 1024 ** 3)}` : ''}
              {d.mb_s ? ` · ${d.mb_s} MB/s` : ''}
              {restante != null ? ` · faltan ${fmtSeg(Math.round(restante))}` : ''}
            </>
          ) : (
            fmtFecha(d.terminado || d.creado)
          )}
          <button className={btnText} onClick={onQuitar} title={d.estado === 'en_curso' ? 'Cancelar la descarga' : 'Quitar de la lista (el modelo no se borra)'}>
            {d.estado === 'en_curso' ? 'Cancelar' : <X className="w-3.5 h-3.5" />}
          </button>
        </span>
      </div>
      {d.estado === 'en_curso' && (
        <div className="h-1.5 rounded-full bg-white/8 overflow-hidden">
          {pct != null ? (
            <div className="h-full rounded-full bg-amber-500 transition-all" style={{ width: `${pct}%` }} />
          ) : (
            <div className="h-full w-1/3 rounded-full bg-amber-500/60 animate-pulse" />
          )}
        </div>
      )}
      {d.error && <p className="text-[11px] text-orange-400 break-words">{d.error}</p>}
      {d.estado === 'terminada' && d.verificado && (
        <p className="text-[11px] text-emerald-400 inline-flex items-center gap-1">
          <CheckCircle2 className="w-3 h-3" /> Comprobado ({d.verificado === 'sha256' ? 'huella SHA-256' : 'formato del archivo'})
        </p>
      )}
    </div>
  )
}

/** Modal «Agregar modelo»: pegar enlace o ruta, revisar, elegir archivo y carpeta, y lanzar la descarga. */
function AgregarModelo({
  open,
  onClose,
  datos,
  onLanzada,
  onError,
}: {
  open: boolean
  onClose: () => void
  datos: ModelosInstalados | null
  onLanzada: (d: ModeloDescarga) => void
  onError: (e: unknown) => void
}) {
  const [origen, setOrigen] = useState('')
  const [info, setInfo] = useState<ModeloRevision | null>(null)
  const [revisando, setRevisando] = useState(false)
  const [fallo, setFallo] = useState('')
  const [archivo, setArchivo] = useState('')
  const [carpeta, setCarpeta] = useState('')
  const [nombre, setNombre] = useState('')
  const [enviando, setEnviando] = useState(false)

  useEffect(() => {
    if (!open) {
      setOrigen('')
      setInfo(null)
      setFallo('')
      setArchivo('')
    }
  }, [open])

  const elegir = (rev: ModeloRevision, a: string) => {
    const f = rev.archivos.find((x) => x.archivo === a)
    setArchivo(a)
    setCarpeta(f?.carpeta_sugerida || 'checkpoints')
    setNombre(a.split('/').pop() || a)
  }

  const revisar = async () => {
    if (!origen.trim()) return
    setRevisando(true)
    setFallo('')
    setInfo(null)
    try {
      const r = await api.revisarModelo(origen.trim())
      setInfo(r)
      elegir(r, r.archivos[0].archivo)
    } catch (e) {
      setFallo(e instanceof Error ? e.message : String(e))
    } finally {
      setRevisando(false)
    }
  }

  const lanzar = async () => {
    if (!info || !archivo || !carpeta) return
    setEnviando(true)
    try {
      const r = await api.agregarModelo({ origen: origen.trim(), archivo, carpeta, nombre: nombre.trim() })
      onLanzada(r.descarga)
      onClose()
    } catch (e) {
      onError(e)
    } finally {
      setEnviando(false)
    }
  }

  const sel = info?.archivos.find((a) => a.archivo === archivo)
  const local = info?.fuente === 'local'
  const nc = noComercial(info?.licencia)
  return (
    <Modal
      open={open}
      onClose={onClose}
      shape="wide"
      icon={<Download />}
      title="Agregar modelo"
      description="Pega el enlace de Hugging Face o Civitai, o la ruta de un archivo de este equipo. Se guarda en su carpeta de modelos sin pisar nada."
      footer={
        <>
          <button className={btnText} onClick={onClose}>
            Cancelar
          </button>
          <button className={btnPrimary} disabled={!info || !archivo || !carpeta || !nombre.trim() || enviando} onClick={lanzar}>
            {enviando ? <Loader2 className="w-4 h-4 animate-spin" /> : local ? <FolderInput className="w-4 h-4" /> : <Download className="w-4 h-4" />}
            {local ? 'Copiar a la carpeta' : 'Descargar'}
          </button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="flex gap-2 items-start">
          <Field
            label="Enlace o ruta"
            className="flex-1"
            hint="huggingface.co/autor/modelo/… · civitai.com/models/123… · D:\Descargas\modelo.safetensors"
          >
            <input
              autoFocus
              className={inputCls}
              value={origen}
              onChange={(e) => setOrigen(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && revisar()}
              placeholder="https://huggingface.co/…"
            />
          </Field>
          <button className={`${btnOutline} h-10`} disabled={revisando || !origen.trim()} onClick={revisar}>
            {revisando ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />} Revisar
          </button>
        </div>
        {datos && (
          <p className="-mt-2 text-[11px] text-slate-400">
            Claves en el servidor: Hugging Face {datos.claves.huggingface ? 'sí' : 'no'} · Civitai {datos.claves.civitai ? 'sí' : 'no'}. Solo hacen falta
            para modelos protegidos y van en el archivo .env del servidor (HF_TOKEN, CIVITAI_TOKEN), nunca aquí.
          </p>
        )}
        {fallo && <p className="text-xs text-orange-400 break-words">{fallo}</p>}

        {info && (
          <div className="space-y-4">
            <div className="bg-sunken border border-white/8 rounded-xl p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13px] font-bold text-slate-100 break-all">{info.titulo}</span>
                {info.pagina && (
                  <a href={info.pagina} target="_blank" rel="noreferrer" className="text-amber-500 hover:text-amber-400" title="Abrir la página del modelo">
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={`${chip} bg-white/8 text-slate-200`}>{FUENTES[info.fuente]}</span>
                {info.tipo_civitai && <span className={`${chip} bg-white/8 text-slate-200`}>{info.tipo_civitai}</span>}
                {info.base && <span className={`${chip} bg-white/8 text-slate-200`}>Base: {info.base}</span>}
                {info.licencia && (
                  <span className={`${chip} ${nc ? 'bg-orange-500/15 text-orange-400' : 'bg-emerald-500/12 text-emerald-400'}`}>Licencia: {info.licencia}</span>
                )}
              </div>
              {nc && (
                <p className="text-[11px] text-orange-400 flex gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" /> Licencia no comercial: sirve para probar, pero no para contenido que se monetice o se venda.
                </p>
              )}
              {info.protegido && (
                <p className="text-[11px] text-orange-400 flex gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" /> Modelo protegido: hay que aceptar su licencia en Hugging Face y tener HF_TOKEN en el .env.
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-medium text-slate-400">
                Archivo ({info.archivos.length})
              </div>
              <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
                {info.archivos.map((a) => (
                  <button
                    key={a.archivo}
                    type="button"
                    role="radio"
                    aria-checked={archivo === a.archivo}
                    onClick={() => elegir(info, a.archivo)}
                    className={`w-full text-left px-3 py-2 rounded-lg border flex items-center gap-2.5 cursor-pointer transition ${
                      archivo === a.archivo ? 'bg-amber-500/10 border-amber-500/50' : 'bg-sunken border-white/10 hover:border-white/20'
                    }`}
                  >
                    <span className={`w-3.5 h-3.5 rounded-full border shrink-0 ${archivo === a.archivo ? 'border-amber-500 bg-amber-500 shadow-[inset_0_0_0_3px_var(--color-sunken)]' : 'border-slate-600'}`} />
                    <span className="min-w-0 flex-1 text-xs text-slate-100 break-all">{a.archivo}</span>
                    {a.existe && <span className={`${chip} bg-white/8 text-slate-300`}>Ya está</span>}
                    <span className="text-[11px] text-slate-400 tabular-nums shrink-0">{gb(a.gb)}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Carpeta" hint={datos?.carpetas.find((c) => c.id === carpeta)?.detalle}>
                <Select
                  value={carpeta}
                  onChange={setCarpeta}
                  options={(datos?.carpetas || []).map((c) => ({ value: c.id, label: c.titulo, hint: c.id }))}
                  ariaLabel="Carpeta de destino"
                />
              </Field>
              <Field label="Nombre del archivo" hint={sel?.gb != null && datos?.disco_libre_gb != null ? `Ocupa ${gb(sel.gb)} · quedan ${gb(datos.disco_libre_gb)} libres` : undefined}>
                <input className={inputCls} value={nombre} onChange={(e) => setNombre(e.target.value)} />
              </Field>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}

export function ModelosView({ tab, onTabChange, onNotify, onError }: { tab?: string; onTabChange: (t: string) => void; onNotify: (m: string) => void; onError: (e: unknown) => void }) {
  const [datos, setDatos] = useState<ModelosInstalados | null>(null)
  const [descargas, setDescargas] = useState<ModeloDescarga[]>([])
  const [cargando, setCargando] = useState(false)
  const [modal, setModal] = useState(false)
  const activasAntes = useRef(0)

  const load = useCallback(async () => {
    setCargando(true)
    try {
      setDatos(await api.listModelos())
    } catch (e) {
      onError(e)
    } finally {
      setCargando(false)
    }
  }, [onError])

  const loadDesc = useCallback(async () => {
    try {
      const d = await api.listDescargas()
      setDescargas(d.descargas)
      return d
    } catch (e) {
      onError(e)
    }
  }, [onError])

  useEffect(() => {
    load()
    loadDesc()
  }, [load, loadDesc])

  // Mientras haya descargas en marcha, se siguen cada 2 s; al acabar una, se recarga la lista de modelos
  const activas = descargas.filter((d) => d.estado === 'en_curso').length
  useEffect(() => {
    if (activas < activasAntes.current) load()
    activasAntes.current = activas
    if (!activas) return
    const t = window.setTimeout(loadDesc, 2000)
    return () => window.clearTimeout(t)
  }, [descargas, activas, load, loadDesc])

  const quitar = async (d: ModeloDescarga) => {
    try {
      await api.quitarDescarga(d.id)
      if (d.estado === 'en_curso') onNotify('Cancelando la descarga…')
      loadDesc()
    } catch (e) {
      onError(e)
    }
  }

  const tipos = datos?.tipos.filter((t) => t.modelos.length > 0) || []
  const activo = tipos.find((t) => t.tipo === tab)?.tipo || 'todos'
  const visibles = activo === 'todos' ? tipos : tipos.filter((t) => t.tipo === activo)
  const total = tipos.reduce((n, t) => n + t.modelos.length, 0)
  const totalGb = tipos.reduce((n, t) => n + t.modelos.reduce((m, x) => m + (x.gb || 0), 0), 0)

  return (
    <div className="space-y-4">
      <PageTabs
        label="Modelos"
        active={activo}
        onChange={(k) => onTabChange(k === 'todos' ? '' : k)}
        tabs={[
          { key: 'todos', label: 'Todos', icon: <Box />, badge: datos ? total : undefined },
          ...tipos.map((t) => ({ key: t.tipo, label: t.titulo, icon: ICONOS[t.tipo], badge: t.modelos.length })),
        ]}
      />
      <PageActions>
        <button className={btnGhost} onClick={() => (load(), loadDesc())} disabled={cargando}>
          <RefreshCw className={`w-3.5 h-3.5 ${cargando ? 'animate-spin' : ''}`} /> Recargar
        </button>
        <button className={btnPrimary} onClick={() => setModal(true)}>
          <Plus className="w-4 h-4" /> Agregar modelo
        </button>
      </PageActions>

      <AgregarModelo
        open={modal}
        onClose={() => setModal(false)}
        datos={datos}
        onError={onError}
        onLanzada={(d) => {
          onNotify(d.fuente === 'local' ? `Copiando ${d.nombre}…` : `Descargando ${d.nombre}…`)
          setDescargas((xs) => [d, ...xs.filter((x) => x.id !== d.id)])
        }}
      />

      {datos && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400 tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            <HardDrive className="w-3.5 h-3.5 text-amber-500" /> {datos.raiz}
          </span>
          <span>· {total} modelos</span>
          <span>· {gb(Math.round(totalGb * 100) / 100)}</span>
          {datos.disco_libre_gb != null && <span>· {gb(datos.disco_libre_gb)} libres en el disco</span>}
        </div>
      )}

      {descargas.length > 0 && (
        <div className="card px-4 py-1">
          {descargas.slice(0, 8).map((d) => (
            <FilaDescarga key={d.id} d={d} onQuitar={() => quitar(d)} />
          ))}
        </div>
      )}

      {!datos ? (
        <div className="p-12 text-center text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mx-auto" />
        </div>
      ) : total === 0 ? (
        <EmptyState
          icon={<Box />}
          title="No hay modelos instalados"
          text={`Agrega uno desde Hugging Face, Civitai o un archivo de este equipo. Se guardan en ${datos.raiz}.`}
          action={
            <button className={btnOutline} onClick={() => setModal(true)}>
              <Plus className="w-4 h-4" /> Agregar modelo
            </button>
          }
        />
      ) : (
        visibles.map((t) => (
          <div key={t.tipo} className="card overflow-hidden">
            <div className="px-4 py-3 border-b border-white/6 flex items-center gap-2">
              <span className="text-amber-500 [&>svg]:w-4 [&>svg]:h-4">{ICONOS[t.tipo]}</span>
              <span className="text-[13px] font-bold text-slate-100">{t.titulo}</span>
              <span className="text-[11px] text-slate-500 tabular-nums">{t.modelos.length}</span>
            </div>
            <div className="divide-y divide-white/6">
              {t.modelos.map((m) => (
                <div key={m.id} className="px-4 py-2.5 grid grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.6fr)_auto] gap-x-4 gap-y-0.5 items-center">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-100 truncate" title={m.nombre}>
                      {m.nombre}
                    </div>
                    <div className="text-[10.5px] text-slate-500 font-mono truncate" title={m.archivo}>
                      {m.archivo}
                    </div>
                  </div>
                  <div className="hidden md:block min-w-0">
                    <span className={`${chip} bg-white/6 text-slate-300 max-w-full truncate`} title={m.carpeta}>
                      {m.carpeta_titulo}
                    </span>
                  </div>
                  <div className="hidden md:block text-[11px] text-slate-400 truncate" title={m.uso}>
                    {m.uso || '—'}
                  </div>
                  <div className="text-[11px] text-slate-300 tabular-nums text-right whitespace-nowrap">{gb(m.gb)}</div>
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  )
}
