import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Eye,
  Film,
  Image as ImageIcon,
  LayoutList,
  Loader2,
  Mic,
  Play,
  Search,
  Sparkles,
  Upload,
  X,
} from 'lucide-react'
import type { EpisodeSummary, StudioProject } from '../api'
import { PageActions, PageSearch, PageTabs } from './ui/PageChrome'
import { btnGhost, btnPrimary, iconBtn } from './ui/controls'

interface Props {
  project: StudioProject
  episodes: EpisodeSummary[]
  counts: Record<string, number>
  statusFilter: string
  search: string
  onStatusChange: (s: string) => void
  onSearchChange: (q: string) => void
  onOpenEpisode: (epNum: number) => void
  onProduceEpisode: (epNum: number) => void
  onUploadCatalog: (file: File) => Promise<void>
  onBatchProduce: () => Promise<void>
  jobRunning: boolean
  busyAction: string | null
}

const PAGE_SIZE = 20

const STATUS_META: Record<string, { label: string; cls: string }> = {
  HECHA: {
    label: 'COMPLETADO',
    cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  },
  EN_REVISION: {
    label: 'EN REVISIÓN',
    cls: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
  },
  EN_PROGRESO: {
    label: 'EN PROGRESO',
    cls: 'bg-sky-500/15 text-sky-300 border-sky-500/40 animate-pulse',
  },
  PENDIENTE: {
    label: 'PENDIENTE',
    cls: 'bg-slate-800/80 text-slate-300 border-slate-700/70',
  },
}

function buildPageNumbers(current: number, total: number): (number | '...')[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)
  const pages: (number | '...')[] = [1]
  if (current > 3) pages.push('...')
  const start = Math.max(2, current - 1)
  const end = Math.min(total - 1, current + 1)
  for (let p = start; p <= end; p++) pages.push(p)
  if (current < total - 2) pages.push('...')
  pages.push(total)
  return pages
}

export const CatalogView: React.FC<Props> = ({
  project,
  episodes,
  counts,
  statusFilter,
  search,
  onStatusChange,
  onSearchChange,
  onOpenEpisode,
  onProduceEpisode,
  onUploadCatalog,
  onBatchProduce,
  jobRunning,
  busyAction,
}) => {
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [page, setPage] = useState(1)

  const totalPages = Math.max(1, Math.ceil(episodes.length / PAGE_SIZE))

  useEffect(() => {
    setPage(1)
  }, [statusFilter, search, project.id])

  useEffect(() => {
    if (page > totalPages) setPage(totalPages)
  }, [page, totalPages])

  const pageEpisodes = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE
    return episodes.slice(start, start + PAGE_SIZE)
  }, [episodes, page])

  const rangeStart = episodes.length === 0 ? 0 : (page - 1) * PAGE_SIZE + 1
  const rangeEnd = Math.min(episodes.length, page * PAGE_SIZE)

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    if (!f) return
    setUploading(true)
    try {
      await onUploadCatalog(f)
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const searchBox = (
    <div className="relative w-full md:w-[380px]">
      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
      <input
        type="text"
        value={search}
        onChange={(e) => onSearchChange(e.target.value)}
        placeholder="Buscar por número, título o personaje…"
        aria-label="Buscar episodios"
        className="w-full h-8 bg-sunken border field pl-9 pr-8 text-xs text-slate-100 placeholder:text-slate-500"
      />
      {search && (
        <button
          onClick={() => onSearchChange('')}
          aria-label="Limpiar búsqueda"
          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-1 cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  )

  return (
    <div className="space-y-3">
      {/* Filtros como pestañas, buscador y acciones en la cabecera común */}
      <PageTabs
        label="Estado de los episodios"
        active={statusFilter}
        onChange={onStatusChange}
        tabs={[
          { key: 'ALL', label: 'Todos', icon: <LayoutList />, badge: counts.total ?? 0 },
          { key: 'EN_REVISION', label: 'En revisión', icon: <Eye />, badge: counts.EN_REVISION ?? 0 },
          { key: 'PENDIENTE', label: 'Pendientes', icon: <Clock />, badge: counts.PENDIENTE ?? 0 },
          { key: 'HECHA', label: 'Completados', icon: <CheckCircle2 />, badge: counts.HECHA ?? 0 },
        ]}
      />
      <PageSearch>{searchBox}</PageSearch>
      <PageActions>
        <input ref={fileRef} type="file" accept=".xlsx,.csv,.json" className="hidden" onChange={handleFile} />
        <button onClick={() => fileRef.current?.click()} disabled={uploading} className={btnGhost} title="Cargar el catálogo desde un Excel o CSV con las columnas numero, titulo, guion y nota (nota es opcional)">
          {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
          <span className="hidden xl:inline">Excel / CSV</span>
        </button>
        <button
          onClick={onBatchProduce}
          disabled={jobRunning || busyAction === 'batch'}
          className={btnPrimary}
          title="Produce todos los episodios pendientes uno tras otro toda la noche sin suspender la PC"
        >
          {busyAction === 'batch' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
          Modo Nocturno
        </button>
      </PageActions>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="w-full md:hidden">{searchBox}</div>
        <div className="ml-auto flex items-center gap-2 text-[11px] text-slate-400 tabular-nums">
          <span>
            Mostrando <strong className="text-slate-200">{rangeStart}–{rangeEnd}</strong> de <strong className="text-slate-200">{episodes.length}</strong>
          </span>
          {totalPages > 1 && (
            <div className="inline-flex items-center gap-1">
              <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={page <= 1} className={iconBtn} aria-label="Página anterior">
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="px-1.5 text-slate-300 font-medium">
                {page}/{totalPages}
              </span>
              <button onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={page >= totalPages} className={iconBtn} aria-label="Página siguiente">
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Episode List (20 per page) */}
      <div className="card overflow-hidden">
        {episodes.length === 0 ? (
          <div className="p-12 text-center">
            <Sparkles className="w-8 h-8 text-slate-500 mx-auto mb-3" />
            <p className="text-slate-300 font-medium">No hay episodios con este filtro.</p>
            <button
              onClick={() => { onStatusChange('ALL'); onSearchChange('') }}
              className="mt-3 px-4 py-2 rounded-lg bg-white/5 hover:bg-white/10 text-xs text-amber-300 cursor-pointer border border-white/14"
            >
              Ver todo el catálogo
            </button>
          </div>
        ) : (
          <div className="divide-y divide-slate-800/60">
            {pageEpisodes.map((ep) => {
              const sm = STATUS_META[ep.estado] || STATUS_META.PENDIENTE
              const total = ep.disk.scenes_total || 16
              const isBusy = busyAction === `produce:${ep.numero}`
              return (
                <div
                  key={ep.numero}
                  className="px-4 py-3 hover:bg-elevated transition flex flex-col md:flex-row md:items-center gap-2.5 justify-between"
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="w-11 h-11 shrink-0 rounded-xl bg-sunken border border-slate-800 flex flex-col items-center justify-center">
                      <span className="text-[9px] uppercase text-slate-500 leading-none">EP</span>
                      <span className="font-display font-bold text-amber-400 text-sm">{String(ep.numero).padStart(3, '0')}</span>
                    </div>

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          onClick={() => onOpenEpisode(ep.numero)}
                          className="font-semibold text-sm text-slate-100 hover:text-amber-300 transition text-left truncate cursor-pointer"
                        >
                          {ep.titulo}
                        </button>
                        <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${sm.cls}`}>
                          {sm.label}
                        </span>
                      </div>

                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
                        {ep.personajes_requeridos.map((c) => {
                          const miss = ep.personajes_faltantes.includes(c)
                          return (
                            <span
                              key={c}
                              className={`px-2 py-0.5 rounded-md border text-[11px] ${
                                miss
                                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                                  : 'bg-slate-800/90 border-slate-700/70 text-slate-300'
                              }`}
                            >
                              {c}{miss ? ' (auto)' : ''}
                            </span>
                          )
                        })}

                        {ep.disk.exists && (
                          <div className="flex items-center gap-2 ml-1 text-[11px]">
                            <span className="inline-flex items-center gap-1 text-slate-300">
                              <Mic className="w-3 h-3 text-emerald-400" /> {ep.disk.audios}/{total}
                            </span>
                            <span className="inline-flex items-center gap-1 text-slate-300">
                              <ImageIcon className="w-3 h-3 text-sky-400" /> {ep.disk.laminas}/{total}
                            </span>
                            <span className="inline-flex items-center gap-1 text-slate-300">
                              <Film className="w-3 h-3 text-amber-400" /> {ep.disk.clips}/{total}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={() => onOpenEpisode(ep.numero)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-100 text-xs font-medium border border-white/14 transition cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5 text-sky-400" />
                      Abrir Estudio
                    </button>

                    {ep.estado === 'EN_PROGRESO' ? (
                      <button
                        onClick={() => onOpenEpisode(ep.numero)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500/20 text-sky-300 border border-sky-500/40 text-xs font-bold cursor-pointer"
                      >
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        Produciendo...
                      </button>
                    ) : ep.estado !== 'HECHA' && (
                      <button
                        onClick={() => onProduceEpisode(ep.numero)}
                        disabled={isBusy || jobRunning}
                        title={jobRunning ? 'Espera a que termine el episodio en progreso' : undefined}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : ep.disk.exists ? <Clock className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                        {ep.disk.exists ? 'Continuar / Animar' : 'Producir'}
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* Bottom Pagination Bar */}
        {totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-800/80 bg-sunken flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-slate-400 tabular-nums">
              Página <strong className="text-white">{page}</strong> de <strong className="text-white">{totalPages}</strong> · {PAGE_SIZE} por página
            </span>

            <div className="flex items-center gap-1">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-700 text-slate-200 text-xs font-medium border border-slate-700 disabled:opacity-35 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" /> Anterior
              </button>

              {buildPageNumbers(page, totalPages).map((item, i) =>
                item === '...' ? (
                  <span key={`el-${i}`} className="px-2 text-xs text-slate-500">…</span>
                ) : (
                  <button
                    key={item}
                    onClick={() => setPage(item)}
                    className={`min-w-[32px] h-8 px-2 rounded-lg text-xs font-semibold tabular-nums transition cursor-pointer border ${
                      item === page
                        ? 'bg-amber-500 text-slate-950 border-amber-400'
                        : 'bg-slate-800/70 hover:bg-slate-700 text-slate-300 border-slate-700/70'
                    }`}
                  >
                    {item}
                  </button>
                )
              )}

              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-700 text-slate-200 text-xs font-medium border border-slate-700 disabled:opacity-35 cursor-pointer"
              >
                Siguiente <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
