// Imagen de un personaje: todas sus fotos y variantes, el prompt exacto de cada una, usar como Master, borrar y
// generar una variante nueva. Va en la ficha del personaje (Estudio › Personajes › Imagen).
import React, { useEffect, useState } from 'react'
import { Copy, Loader2, Lock, RefreshCw, ShieldCheck, Star, Trash2 } from 'lucide-react'
import { api, type CharacterDetail, type CharacterImageItem } from '../api'
import { LazyImg } from './ui/LazyImg'

interface Props {
  projectId: string
  slug: string
  onRegenerate: (slug: string, feedback: string) => Promise<void>
  onRefreshCharacters: () => Promise<void>
  onDeleted: () => void
  onNotify: (msg: string) => void
  onError: (err: unknown) => void
  busyAction: string | null
}

export function CharacterImagePanel({ projectId, slug, onRegenerate, onRefreshCharacters, onDeleted, onNotify, onError, busyAction }: Props) {
  const [detail, setDetail] = useState<CharacterDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [activeImg, setActiveImg] = useState<CharacterImageItem | null>(null)
  const [feedback, setFeedback] = useState('')
  const [working, setWorking] = useState<string | null>(null)
  const [confirmDeleteChar, setConfirmDeleteChar] = useState(false)

  const openDetail = async (slug: string) => {
    setDetailLoading(true)
    setConfirmDeleteChar(false)
    setFeedback('')
    try {
      const d = await api.getCharacterDetail(projectId, slug)
      setDetail(d)
      setActiveImg(d.images[0] || null)
    } catch (e) {
      onError(e)
    } finally {
      setDetailLoading(false)
    }
  }

  const handleSetMaster = async (img: CharacterImageItem) => {
    if (!detail) return
    setWorking(`master:${img.filename}`)
    try {
      await api.setCharacterMaster(projectId, detail.slug, img.filename)
      onNotify(`"${img.filename}" activado como Master oficial de ${detail.name}`)
      await Promise.all([openDetail(detail.slug), onRefreshCharacters()])
    } catch (e) {
      onError(e)
    } finally {
      setWorking(null)
    }
  }

  const handleDeleteImage = async (img: CharacterImageItem) => {
    if (!detail) return
    setWorking(`del:${img.filename}`)
    try {
      await api.deleteCharacterImage(projectId, detail.slug, img.filename)
      onNotify(`Imagen "${img.filename}" eliminada de ${detail.name}`)
      await Promise.all([openDetail(detail.slug), onRefreshCharacters()])
    } catch (e) {
      onError(e)
    } finally {
      setWorking(null)
    }
  }

  const handleDeleteCharacter = async () => {
    if (!detail) return
    setWorking('delete_char')
    try {
      const r = await api.deleteCharacter(projectId, detail.slug)
      onNotify(r.message || `Personaje ${detail.name} eliminado`)
      setDetail(null)
      setActiveImg(null)
      setConfirmDeleteChar(false)
      await onRefreshCharacters()
      onDeleted()
    } catch (e) {
      onError(e)
    } finally {
      setWorking(null)
    }
  }

  const handleRegenVariant = async () => {
    if (!detail) return
    setWorking('regen')
    try {
      await onRegenerate(detail.slug, feedback.trim())
      setFeedback('')
      await Promise.all([openDetail(detail.slug), onRefreshCharacters()])
    } finally {
      setWorking(null)
    }
  }

  useEffect(() => {
    openDetail(slug)
  }, [projectId, slug])

  if (!detail)
    return (
      <div className="p-12 text-center text-slate-400 flex items-center justify-center gap-2 text-sm">
        {detailLoading ? (
          <>
            <Loader2 className="w-5 h-5 animate-spin text-amber-400" /> Cargando diseños del personaje...
          </>
        ) : (
          'No se pudo cargar la imagen de este personaje.'
        )}
      </div>
    )

  return (
    <div className="card overflow-hidden">
      {/* Body */}
      <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left: All Design Variants */}
        <div className="lg:col-span-7 space-y-3">
          <div className="text-xs font-medium text-slate-400">
            Fotos y variantes de diseño ({detail.images.length}) — haz clic para ver el prompt exacto:
          </div>

          {detail.images.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 bg-sunken rounded-xl border border-slate-800">
              Este personaje no tiene imágenes guardadas.
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {detail.images.map((img) => {
                const isSel = activeImg?.filename === img.filename
                return (
                  <div
                    key={img.filename}
                    onClick={() => setActiveImg(img)}
                    className={`rounded-xl overflow-hidden border transition cursor-pointer bg-sunken flex flex-col ${
                      isSel ? 'border-amber-400 ring-2 ring-amber-400/25' : 'border-slate-800 hover:border-slate-600'
                    }`}
                  >
                    <div className="aspect-[3/4] relative overflow-hidden bg-black/30">
                      {img.image_url && <LazyImg src={img.image_url} alt={img.filename} fit="contain" />}
                      {img.is_master && (
                        <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-amber-500 text-slate-950 text-[10px] font-bold inline-flex items-center gap-0.5">
                          <Star className="w-2.5 h-2.5 fill-current" /> MASTER
                        </span>
                      )}
                    </div>
                    <div className="p-2 flex items-center justify-between gap-1 text-[10px] text-slate-400">
                      <span className="truncate" title={img.filename}>{img.filename}</span>
                      <span className="shrink-0">{img.size_kb} KB</span>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          {/* Generate New Variant */}
          <div className="bg-sunken/80 border border-slate-800 rounded-xl p-3.5 space-y-2.5">
            <div className="text-xs font-semibold text-slate-200">
              Generar nueva variante (conserva el Master actual en el historial)
            </div>
            <textarea
              rows={2}
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              placeholder="Opcional: nota de dirección (ej. pelo más claro, ropa de otro color, expresión alegre)..."
              className="w-full bg-panel border field p-2.5 text-xs text-slate-100 placeholder:text-slate-500"
            />
            <button
              onClick={handleRegenVariant}
              disabled={!!working || !!busyAction}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold transition cursor-pointer disabled:opacity-45"
            >
              {working === 'regen' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
              {working === 'regen' ? 'Generando nueva variante (~32 s)...' : 'Generar nueva variante'}
            </button>
          </div>
        </div>

        {/* Right: Selected Photo Prompt & Actions */}
        <div className="lg:col-span-5 space-y-3">
          {activeImg ? (
            <div className="bg-sunken border border-slate-800 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-white truncate">{activeImg.filename}</span>
                <span className="text-[10px] text-slate-500">{activeImg.created_at}</span>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-amber-300">
                    {activeImg.has_recorded_prompt ? 'Prompt exacto usado para esta foto:' : 'Prompt plantilla del personaje:'}
                  </span>
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(activeImg.prompt)
                      onNotify('Prompt copiado al portapapeles')
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/5 hover:bg-white/10 text-[10px] text-slate-200 cursor-pointer border border-white/14"
                  >
                    <Copy className="w-3 h-3" /> Copiar
                  </button>
                </div>
                <div className="p-3 rounded-lg bg-panel border border-slate-800 text-[11px] text-slate-300 leading-relaxed max-h-48 overflow-y-auto select-text">
                  {activeImg.prompt}
                </div>
              </div>

              <div className="flex flex-wrap gap-2 pt-1">
                {!activeImg.is_master && (
                  <button
                    onClick={() => handleSetMaster(activeImg)}
                    disabled={!!working}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/35 text-xs font-semibold cursor-pointer disabled:opacity-45"
                  >
                    {working === `master:${activeImg.filename}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Star className="w-3.5 h-3.5" />}
                    Usar como Master
                  </button>
                )}

                {!(detail.is_style_anchor && activeImg.is_master) ? (
                  <button
                    onClick={() => handleDeleteImage(activeImg)}
                    disabled={!!working}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-rose-500/15 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-500/35 text-xs font-semibold cursor-pointer disabled:opacity-45"
                  >
                    {working === `del:${activeImg.filename}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                    Eliminar esta foto
                  </button>
                ) : (
                  <div className="w-full px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-300 flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 shrink-0" />
                    El Master activo de una referencia protegida no se puede borrar (solo sus variantes internas).
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {/* Delete Character Section */}
          <div className="bg-sunken border border-slate-800 rounded-xl p-4 space-y-2.5">
            {detail.is_style_anchor ? (
              <div className="flex items-start gap-2 text-xs text-amber-300/90">
                <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  <strong>{detail.name}</strong> es un personaje de referencia de estilo del proyecto. No se puede eliminar como personaje; solo puedes gestionar o borrar variantes internas.
                </span>
              </div>
            ) : !confirmDeleteChar ? (
              <div className="space-y-2">
                <p className="text-[11px] text-slate-400">
                  Eliminar el personaje no borra tus episodios existentes: si ya tienen imágenes, se conservan. Solo se volverá a crear automáticamente si luego regeneras láminas de un episodio que lo use.
                </p>
                <button
                  onClick={() => setConfirmDeleteChar(true)}
                  disabled={!!working}
                  className="w-full py-2 px-3 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/30 text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Eliminar personaje "{detail.name}"
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-xs text-rose-300 font-medium">
                  ¿Confirmas eliminar el personaje <strong>{detail.name}</strong> y todas sus variantes?
                </p>
                <div className="flex gap-2">
                  <button
                    onClick={() => setConfirmDeleteChar(false)}
                    className="flex-1 py-2 rounded-lg bg-white/5 text-slate-300 text-xs cursor-pointer border border-white/14"
                  >
                    Cancelar
                  </button>
                  <button
                    onClick={handleDeleteCharacter}
                    disabled={working === 'delete_char'}
                    className="flex-1 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    {working === 'delete_char' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                    Sí, eliminar
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
