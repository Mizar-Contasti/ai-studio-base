import React, { useEffect, useState } from 'react'
import { Box, Download, Loader2, Play, RefreshCw, Trash2 } from 'lucide-react'
import { Select } from './ui/Select'
import { LazyImg } from './ui/LazyImg'
import { PageActions } from './ui/PageChrome'
import { btnGhost } from './ui/controls'
import { api, type ModelingAsset, type StudioProject } from '../api'

interface Props {
  project: StudioProject
  onNotify: (msg: string) => void
  onError: (err: unknown) => void
}

const VIEW_PRESETS = [
  { id: 'turnaround', label: 'Hoja Ortográfica (Frente / Perfil / Espalda)' },
  { id: 'isometric', label: 'Concepto Isométrico 3D (Juego / Three.js)' },
  { id: 'clay', label: 'Escultura Clay Mate (Topología limpia)' },
]

export const ModelingStudioView: React.FC<Props> = ({ project, onNotify, onError }) => {
  const [assets, setAssets] = useState<ModelingAsset[]>([])
  const [title, setTitle] = useState('')
  const [prompt, setPrompt] = useState('')
  const [viewPreset, setViewPreset] = useState('turnaround')
  const [useAnchor, setUseAnchor] = useState(false)
  const [loading, setLoading] = useState(true)
  const [generating, setGenerating] = useState(false)

  const loadAssets = async () => {
    setLoading(true)
    try {
      const r = await api.listModeling(project.id)
      setAssets(r.assets || [])
    } catch (e) {
      onError(e)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    loadAssets()
  }, [project.id])

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!prompt.trim()) return
    setGenerating(true)
    try {
      const r = await api.generateModeling(project.id, {
        prompt: prompt.trim(),
        title: title.trim(),
        view_preset: viewPreset,
        use_style_anchor: useAnchor,
      })
      if (r.asset) {
        setAssets((prev) => [r.asset, ...prev])
        setTitle('')
        onNotify(`Referencia de modelado "${r.asset.title}" generada`)
      }
    } catch (e) {
      onError(e)
    } finally {
      setGenerating(false)
    }
  }

  const handleDelete = async (filename: string) => {
    try {
      await api.deleteModeling(project.id, filename)
      setAssets((prev) => prev.filter((a) => a.filename !== filename))
      onNotify('Referencia eliminada')
    } catch (e) {
      onError(e)
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={handleGenerate} className="card p-5 space-y-4">
        <PageActions>
          <button type="button" onClick={loadAssets} className={btnGhost}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Recargar
          </button>
        </PageActions>
        <p className="text-xs text-slate-400">
          Genera hojas de referencia ortográficas (turnaround, isométrico, clay) listas para Blender o Three.js.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-[11px] text-slate-400">Nombre del asset</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ej. Espada_Cristal_01"
              className="w-full bg-sunken border field px-3 py-2 text-xs text-slate-100"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px] text-slate-400">Tipo de vista para modelado</label>
            <Select
              size="sm"
              ariaLabel="Tipo de vista para modelado"
              value={viewPreset}
              onChange={setViewPreset}
              options={VIEW_PRESETS.map((v) => ({ value: v.id, label: v.label }))}
            />
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-[11px] text-slate-400">Descripción del objeto / personaje a modelar</label>
          <textarea
            rows={3}
            required
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Ej. Stylized low-poly wooden lantern with warm glass panels and iron handle..."
            className="w-full bg-sunken border field p-3 text-sm text-slate-100 placeholder:text-slate-500"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
            <input type="checkbox" checked={useAnchor} onChange={(e) => setUseAnchor(e.target.checked)} className="accent-violet-500" />
            Usar los personajes de referencia de estilo como ancla
          </label>
          <button
            type="submit"
            disabled={generating || !prompt.trim()}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-violet-500 hover:bg-violet-400 text-white font-bold text-xs transition cursor-pointer disabled:opacity-45"
          >
            {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            {generating ? 'Generando referencia (~32 s)...' : 'Generar Hoja de Modelado'}
          </button>
        </div>
      </form>

      {/* Gallery */}
      {assets.length === 0 ? (
        <div className="card p-10 text-center text-slate-400 text-xs">
          <Box className="w-7 h-7 mx-auto mb-2 opacity-50" />
          Aún no hay hojas de modelado en <strong>{project.name}</strong>.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {assets.map((a) => (
            <div key={a.filename} className="card overflow-hidden flex flex-col">
              <div className="relative aspect-[3/4] bg-sunken overflow-hidden">
                {a.image_url && <LazyImg src={a.image_url} alt={a.title} fit="contain" />}
              </div>
              <div className="p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-sm text-white truncate">{a.title}</span>
                  <span className="text-[10px] text-violet-300 uppercase px-2 py-0.5 rounded bg-violet-500/15">{a.view_preset}</span>
                </div>
                <p className="text-[11px] text-slate-400 line-clamp-2">{a.prompt}</p>
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[10px] text-slate-500">{a.created_at}</span>
                  <div className="flex gap-1.5">
                    {a.image_url && (
                      <a href={a.image_url} download={a.filename} className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-200 border border-white/14">
                        <Download className="w-3.5 h-3.5" />
                      </a>
                    )}
                    <button
                      onClick={() => handleDelete(a.filename)}
                      className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-600 text-rose-300 hover:text-white cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
