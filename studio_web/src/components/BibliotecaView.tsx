// Audio › Biblioteca: los audios ya generados del proyecto, juntos en una tabla:
// frases generadas desde Audio › Plantillas y frases de lotes (MCP studio_generate_lines). Filtros, escuchar, descargar y borrar.
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Download, Library, Loader2, RefreshCw, Search, Trash2, X } from 'lucide-react'
import { api, type LinesStatus, type VoiceClip } from '../api'
import { PageActions, PageSearch } from './ui/PageChrome'
import { Select } from './ui/Select'
import { EmptyState } from './ui/EmptyState'
import { btnGhost, iconBtn } from './ui/controls'

interface Row {
  key: string
  origen: 'frase' | 'lote'
  personaje: string
  texto: string
  idioma: string
  duracion: number
  creado: string
  url: string | null
  archivo?: string
}

const PAGE = 50

export function BibliotecaView({ projectId, onNotify, onError }: { projectId: string; onNotify: (m: string) => void; onError: (e: unknown) => void }) {
  const [clips, setClips] = useState<VoiceClip[] | null>(null)
  const [lines, setLines] = useState<LinesStatus | null>(null)
  const [q, setQ] = useState('')
  const [who, setWho] = useState('')
  const [lang, setLang] = useState('')
  const [origen, setOrigen] = useState('')
  const [shown, setShown] = useState(PAGE)
  const [confirmDel, setConfirmDel] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [c, l] = await Promise.all([api.listClips(projectId), api.linesStatus(projectId)])
      setClips(c.clips)
      setLines(l)
    } catch (e) {
      onError(e)
    }
  }, [projectId, onError])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    if (!lines?.job?.running) return
    const t = setInterval(load, 6000)
    return () => clearInterval(t)
  }, [lines?.job?.running, load])

  const rows: Row[] = useMemo(() => {
    const out: Row[] = []
    for (const c of clips || [])
      out.push({ key: `s:${c.archivo}`, origen: 'frase', personaje: c.personaje || c.voz_nombre, texto: c.texto, idioma: c.idioma, duracion: c.duracion, creado: c.creado, url: c.url, archivo: c.archivo })
    for (const [l, files] of Object.entries(lines?.archivos || {}))
      for (const [id, f] of Object.entries(files))
        out.push({ key: `l:${l}:${id}`, origen: 'lote', personaje: f.personaje, texto: f.texto, idioma: l, duracion: f.duracion, creado: f.creado || '', url: f.url || null })
    return out.sort((a, b) => (b.creado || '').localeCompare(a.creado || ''))
  }, [clips, lines])

  const personajes = useMemo(() => Array.from(new Set(rows.map((r) => r.personaje).filter(Boolean))).sort(), [rows])
  const filtered = rows.filter(
    (r) =>
      (!who || r.personaje === who) &&
      (!lang || r.idioma === lang) &&
      (!origen || r.origen === origen) &&
      (!q || `${r.personaje} ${r.texto}`.toLowerCase().includes(q.toLowerCase())),
  )

  const remove = async (r: Row) => {
    if (!r.archivo) return
    setDeleting(r.key)
    try {
      await api.deleteClip(projectId, r.archivo)
      setClips((cs) => (cs || []).filter((c) => c.archivo !== r.archivo))
      onNotify('Audio borrado')
    } catch (e) {
      onError(e)
    } finally {
      setDeleting(null)
      setConfirmDel(null)
    }
  }

  const searchBox = (
    <div className="relative w-full md:w-[380px]">
      <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Buscar por texto o personaje…"
        aria-label="Buscar audios"
        className="w-full h-8 bg-sunken border field pl-9 pr-8 text-xs text-slate-100 placeholder:text-slate-500"
      />
      {q && (
        <button onClick={() => setQ('')} aria-label="Limpiar búsqueda" className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-1 cursor-pointer">
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  )

  if (!clips || !lines)
    return (
      <div className="p-12 text-center text-slate-400">
        <Loader2 className="w-6 h-6 animate-spin mx-auto" />
      </div>
    )

  const job = lines.job
  return (
    <>
      <PageSearch>{searchBox}</PageSearch>
      <PageActions>
        <button className={btnGhost} onClick={() => load()}>
          <RefreshCw className="w-3.5 h-3.5" /> Recargar
        </button>
      </PageActions>

      <div className="space-y-4">
        {job?.running && (
          <div className="card p-3 flex items-center gap-2 text-xs text-amber-200">
            <Loader2 className="w-4 h-4 animate-spin text-amber-500" /> Lote en marcha: {job.hechas}/{job.total} · {job.actual}
          </div>
        )}

        <div className="flex flex-wrap items-end gap-3">
          <div className="w-full md:hidden">{searchBox}</div>
          <div className="w-48">
            <Select size="sm" ariaLabel="Personaje" placeholder="Todos los personajes" value={who} onChange={setWho} options={[{ value: '', label: 'Todos los personajes' }, ...personajes.map((p) => ({ value: p, label: p }))]} />
          </div>
          <div className="w-36">
            <Select size="sm" ariaLabel="Idioma" value={lang} onChange={setLang} options={[{ value: '', label: 'Todos los idiomas' }, { value: 'es', label: 'Español' }, { value: 'en', label: 'Inglés' }]} />
          </div>
          <div className="w-40">
            <Select size="sm" ariaLabel="Origen" value={origen} onChange={setOrigen} options={[{ value: '', label: 'Todo' }, { value: 'frase', label: 'Frases' }, { value: 'lote', label: 'Lotes' }]} />
          </div>
          <span className="ml-auto text-[11px] text-slate-400 tabular-nums">
            {filtered.length} de {rows.length} audios
          </span>
        </div>

        {rows.length === 0 ? (
          <EmptyState icon={<Library />} title="Aún no hay audios generados" text="Crea plantillas en Audio › Plantillas y genéralas con un personaje: aparecerán aquí." />
        ) : filtered.length === 0 ? (
          <EmptyState variant="simple" text="Ningún audio con estos filtros." />
        ) : (
          <div className="card rounded-3xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-white/5 text-left text-slate-300">
                  <tr className="h-11">
                    <th className="px-4 font-semibold w-[17rem]">Audio</th>
                    <th className="px-4 font-semibold">Personaje</th>
                    <th className="px-4 font-semibold">Texto</th>
                    <th className="px-4 font-semibold">Idioma</th>
                    <th className="px-4 font-semibold">Origen</th>
                    <th className="px-4 font-semibold text-right">Duración</th>
                    <th className="px-4 font-semibold">Fecha</th>
                    <th className="px-4 font-semibold text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.slice(0, shown).map((r) => (
                    <tr key={r.key} className="border-t border-white/6 hover:bg-white/[0.04]">
                      <td className="px-4 py-2">{r.url && <audio controls preload="none" src={r.url} className="w-64 h-8" />}</td>
                      <td className="px-4 py-2 text-slate-200 whitespace-nowrap">{r.personaje}</td>
                      <td className="px-4 py-2 text-slate-300 max-w-[28rem]">
                        <span className="line-clamp-2">{r.texto}</span>
                      </td>
                      <td className="px-4 py-2">
                        <span className="px-1.5 h-5 inline-flex items-center rounded-full border border-amber-500/70 text-amber-500 text-[10px] font-bold">{r.idioma.toUpperCase()}</span>
                      </td>
                      <td className="px-4 py-2 text-slate-400">{r.origen === 'frase' ? 'Frase' : 'Lote'}</td>
                      <td className="px-4 py-2 text-right tabular-nums text-slate-300">{r.duracion ? `${r.duracion}s` : '—'}</td>
                      <td className="px-4 py-2 tabular-nums text-slate-400 whitespace-nowrap">{r.creado ? r.creado.slice(0, 16) : '—'}</td>
                      <td className="px-4 py-2">
                        <div className="flex items-center justify-end gap-1.5">
                          {r.url && (
                            <a href={r.url} download className={iconBtn} title="Descargar" aria-label="Descargar">
                              <Download className="w-3.5 h-3.5" />
                            </a>
                          )}
                          {r.origen === 'frase' &&
                            (confirmDel === r.key ? (
                              <button className="h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer" disabled={deleting === r.key} onClick={() => remove(r)}>
                                {deleting === r.key ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : '¿Borrar?'}
                              </button>
                            ) : (
                              <button className={`${iconBtn} hover:!text-rose-400`} title="Borrar" aria-label="Borrar" onClick={() => setConfirmDel(r.key)}>
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            ))}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {filtered.length > shown && (
              <div className="p-3 text-center border-t border-white/6">
                <button className={btnGhost} onClick={() => setShown((n) => n + PAGE)}>
                  Mostrar {Math.min(PAGE, filtered.length - shown)} más
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}
