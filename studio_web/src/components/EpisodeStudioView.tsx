import React, { useEffect, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  Loader2,
  Maximize2,
  Mic,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Subtitles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react'
import { LazyImg } from './ui/LazyImg'
import type { EpisodeDetail, SceneDetail } from '../api'

interface Props {
  episode: EpisodeDetail | null
  loading: boolean
  onBack: () => void
  onRefresh: () => void
  onSwitchEpisode: (epNum: number) => void
  onAction: (
    action: 'produce' | 'approve' | 'revise_scene' | 'retry_scene' | 'discard' | 'generate_storyboard',
    extra?: { scene_num?: number; feedback?: string; scope?: 'videos' | 'images' | 'audio' | 'subs' | 'all' },
  ) => Promise<void>
  onUpdateScene: (sceneNum: number, payload: { narration?: string; image_prompt?: string; video_prompt?: string }) => Promise<void>
  busyAction: string | null
}

export const EpisodeStudioView: React.FC<Props> = ({
  episode,
  loading,
  onBack,
  onRefresh,
  onSwitchEpisode,
  onAction,
  onUpdateScene,
  busyAction,
}) => {
  const [previewTab, setPreviewTab] = useState<'video' | 'title' | 'mosaic' | 'subs'>('video')
  const [discardOpen, setDiscardOpen] = useState(false)
  const [discardingScope, setDiscardingScope] = useState<string | null>(null)
  const [reviseScene, setReviseScene] = useState<SceneDetail | null>(null)
  const [feedback, setFeedback] = useState('')
  const [editScene, setEditScene] = useState<SceneDetail | null>(null)
  const [editNarr, setEditNarr] = useState('')
  const [editImgP, setEditImgP] = useState('')
  const [editVidP, setEditVidP] = useState('')
  const [savingScene, setSavingScene] = useState(false)
  const [activeClipIdx, setActiveClipIdx] = useState<number | null>(null)
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null)

  // Keyboard navigation inside Lightbox (Esc / Left / Right)
  useEffect(() => {
    if (lightboxIdx === null || !episode) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxIdx(null)
      else if (e.key === 'ArrowRight') setLightboxIdx((prev) => (prev !== null ? Math.min(episode.scenes.length - 1, prev + 1) : null))
      else if (e.key === 'ArrowLeft') setLightboxIdx((prev) => (prev !== null ? Math.max(0, prev - 1) : null))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightboxIdx, episode])

  if (loading && !episode) {
    return (
      <div className="flex items-center justify-center py-24 text-slate-400 gap-3">
        <Loader2 className="w-5 h-5 animate-spin text-amber-400" />
        Cargando estudio del episodio...
      </div>
    )
  }

  if (!episode) {
    return (
      <div className="card p-12 text-center">
        <Film className="w-10 h-10 text-slate-600 mx-auto mb-3" />
        <h3 className="text-lg font-display font-semibold text-white">Selecciona un episodio del catálogo</h3>
        <p className="text-sm text-slate-400 mt-1">Aquí verás el reproductor 9:16, audio master, subtítulos, las escenas animadas y los controles.</p>
        <button onClick={onBack} className="mt-4 px-4 py-2 rounded-lg bg-amber-500 text-slate-950 text-xs font-semibold cursor-pointer">
          Ir al Catálogo
        </button>
      </div>
    )
  }

  const total = episode.disk.scenes_total || episode.scenes.length || 16
  const isProducing = Boolean(episode.job?.running && episode.job?.current_episode === episode.numero)
  const lastErr = episode.job?.last_error || ''
  const pct = isProducing ? Math.max(4, Math.min(100, episode.job?.progress_pct ?? 10)) : 0
  const audioDone = episode.disk.audios >= total && total > 0
  const imagesDone = episode.disk.laminas >= total && total > 0
  const videosDone = episode.disk.clips >= total && total > 0
  const subsDone = Boolean(episode.subtitles_ass_url || episode.subtitles.length > 0)
  const masterDone = Boolean(episode.master_video_url && episode.video_is_animated)

  const nextStepHint = isProducing
    ? `${episode.job.detail || 'Procesando en la GPU...'} · Se actualiza solo cada 4s`
    : lastErr
      ? `Se detuvo con error: ${lastErr}`
      : episode.estado === 'HECHA'
        ? 'Episodio aprobado.'
        : !audioDone || !imagesDone
          ? `Avance guardado (${episode.disk.laminas}/${total} láminas, ${episode.disk.clips}/${total} clips). Pulsa «Continuar» para retomar exactamente donde se quedó.`
          : !videosDone
            ? `Audio (${episode.disk.audios}/${total}) y Láminas (${episode.disk.laminas}/${total}) listos. Pulsa «Animar Wan 2.2» para continuar.`
            : 'Video animado Wan 2.2 + subtítulos listo para revisión. Pulsa «Aprobar» o corrige cualquier escena.'

  const steps = [
    { label: '1. Audio', val: `${episode.disk.audios}/${total}`, done: audioDone, active: isProducing && episode.job.stage === 'audio' },
    { label: '2. Láminas', val: `${episode.disk.laminas}/${total}`, done: imagesDone, active: isProducing && episode.job.stage === 'images' },
    { label: '3. Video Wan 2.2', val: `${episode.disk.clips}/${total}`, done: videosDone, active: isProducing && episode.job.stage === 'videos' },
    { label: '4. Subtítulos', val: subsDone ? `${episode.subtitles.length} líneas` : 'Pendiente', done: subsDone, active: isProducing && episode.job.stage === 'assemble' },
    { label: '5. Máster 9:16', val: masterDone ? 'Animado' : episode.master_video_url ? 'Animatic' : 'Pendiente', done: masterDone, active: isProducing && episode.job.stage === 'deliver' },
  ]

  const submitRevision = async () => {
    if (!reviseScene || !feedback.trim()) return
    await onAction('revise_scene', { scene_num: reviseScene.index, feedback: feedback.trim() })
    setReviseScene(null)
    setFeedback('')
  }

  const lightboxScene = lightboxIdx !== null ? episode.scenes[lightboxIdx] : null

  return (
    <div className="space-y-4">
      {/* Unified Command Header + 4 Primary Buttons + 5-Step Pipeline */}
      <div className="card p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              onClick={onBack}
              className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-slate-200 border border-white/14 cursor-pointer shrink-0"
              aria-label="Volver al catálogo"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>

            {/* Quick Prev / Next Episode Switcher */}
            <div className="flex items-center bg-canvas border border-white/8 rounded-lg p-0.5 shrink-0">
              <button
                onClick={() => episode.numero > 1 && onSwitchEpisode(episode.numero - 1)}
                disabled={episode.numero <= 1}
                className="p-1.5 text-slate-400 hover:text-white disabled:opacity-30 cursor-pointer"
                title="Episodio anterior"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="px-2 text-xs font-display font-bold text-amber-400 tabular-nums">
                EP {String(episode.numero).padStart(3, '0')}
              </span>
              <button
                onClick={() => onSwitchEpisode(episode.numero + 1)}
                className="p-1.5 text-slate-400 hover:text-white cursor-pointer"
                title="Siguiente episodio"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-display font-bold text-white truncate">{episode.titulo}</h2>
                <span
                  className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${
                    isProducing
                      ? 'bg-sky-500/15 text-sky-300 border-sky-500/40 animate-pulse'
                      : episode.estado === 'HECHA'
                        ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                        : episode.estado === 'EN_REVISION'
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                          : 'bg-white/6 text-slate-300 border-white/10'
                  }`}
                >
                  {isProducing ? `En progreso · ${episode.job.stage}` : episode.estado}
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5 line-clamp-1" title={episode.guion || undefined}>
                {episode.nota ? `Nota final: ${episode.nota}` : episode.guion ? `Guion: ${episode.guion}` : 'Sin guion registrado'}
              </p>
            </div>
          </div>

          {/* 4 CORE ACTION BUTTONS — ALWAYS VISIBLE AT TOP */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => onAction('produce')}
              disabled={!!busyAction || isProducing}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold transition cursor-pointer disabled:opacity-45"
            >
              {busyAction === 'produce' || isProducing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
              {!videosDone && imagesDone ? 'Animar Wan 2.2' : episode.disk.exists ? 'Continuar' : 'Producir'}
            </button>

            <button
              onClick={() => onAction('approve')}
              disabled={!!busyAction || !episode.master_video_url || isProducing}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-bold transition cursor-pointer disabled:opacity-40"
            >
              {busyAction === 'approve' ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
              Aprobar
            </button>

            <button
              onClick={() => {
                const first = episode.scenes[0]
                if (first) setReviseScene(first)
              }}
              disabled={!!busyAction || episode.scenes.length === 0 || isProducing}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/5 hover:bg-white/10 text-slate-100 text-xs font-semibold border border-white/14 transition cursor-pointer disabled:opacity-40"
            >
              <Wrench className="w-3.5 h-3.5 text-sky-400" />
              Corregir
            </button>

            {((episode.disk.clips > 0 || Boolean(episode.master_video_url)) ||
              (episode.disk.laminas > 0 || Boolean(episode.qa_mosaic_url)) ||
              (episode.disk.audios > 0 || Boolean(episode.master_audio_url)) ||
              Boolean(episode.subtitles_ass_url) ||
              (episode.subtitles && episode.subtitles.length > 0) ||
              episode.disk.exists) && (
              <button
                onClick={() => setDiscardOpen(true)}
                disabled={!!busyAction || isProducing}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-xs font-semibold border border-rose-500/30 transition cursor-pointer disabled:opacity-40"
              >
                {busyAction === 'discard' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                Desechar...
              </button>
            )}

            <button
              onClick={onRefresh}
              className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 border border-white/14 cursor-pointer"
              title="Actualizar ahora"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-amber-400' : ''}`} />
            </button>
          </div>
        </div>

        {/* 5-Step Pipeline Progress Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {steps.map((st) => (
            <div
              key={st.label}
              className={`rounded-xl px-3 py-2 border text-xs flex items-center justify-between ${
                st.active
                  ? 'bg-sky-500/15 border-sky-400/60 text-sky-200'
                  : st.done
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                    : 'bg-canvas border-white/8 text-slate-400'
              }`}
            >
              <span className="font-medium truncate">{st.label}</span>
              <span className="font-display font-bold ml-2 shrink-0 tabular-nums">{st.val}</span>
            </div>
          ))}
        </div>

        {/* Smooth Linear Progress Bar when running */}
        {isProducing && (
          <div className="h-1.5 w-full rounded-full bg-canvas overflow-hidden">
            <div
              className="h-full bg-amber-400 transition-all duration-500 rounded-full"
              style={{ width: `${pct}%` }}
            />
          </div>
        )}

        {/* Live Status / Next Action / Error Banner WITH 1-CLICK RETRY FROM HERE */}
        <div
          className={`rounded-xl px-3.5 py-2.5 border text-xs flex flex-wrap items-center justify-between gap-3 ${
            lastErr
              ? 'bg-rose-500/10 border-rose-500/40 text-rose-200'
              : isProducing
                ? 'bg-amber-500/10 border-amber-500/35 text-amber-200'
                : 'bg-canvas border-white/8 text-slate-300'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {lastErr ? (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            ) : isProducing ? (
              <Activity className="w-4 h-4 text-amber-400 animate-pulse shrink-0" />
            ) : (
              <Sparkles className="w-4 h-4 text-amber-400 shrink-0" />
            )}
            <span className="break-words">{nextStepHint}</span>
          </div>

          {lastErr && !isProducing && (
            <button
              onClick={() => onAction('produce')}
              disabled={!!busyAction}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500 hover:bg-rose-400 text-white font-bold shrink-0 cursor-pointer transition"
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reintentar desde aquí
            </button>
          )}

          {isProducing && (
            <span className="font-display font-bold text-amber-300 shrink-0 tabular-nums">{pct}%</span>
          )}
        </div>
      </div>

      {/* Main Master-Detail Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Left Stage: Vertical 9:16 Player + Subtitles + Audio */}
        <div className="xl:col-span-4 space-y-4">
          <div className="card p-4 space-y-3 sticky top-20">
            <div className="grid grid-cols-4 border-b border-white/8" role="tablist" aria-label="Vista previa">
              {[
                { k: 'video', label: 'Video 9:16' },
                { k: 'subs', label: 'Subtítulos' },
                { k: 'title', label: 'Portada' },
                { k: 'mosaic', label: 'Mosaico' },
              ].map((t) => (
                <button
                  key={t.k}
                  role="tab"
                  aria-selected={previewTab === t.k}
                  onClick={() => setPreviewTab(t.k as 'video' | 'title' | 'mosaic' | 'subs')}
                  className={`-mb-px h-9 border-b-[3px] text-[11px] font-semibold transition cursor-pointer ${
                    previewTab === t.k ? 'border-amber-500 text-amber-500' : 'border-transparent text-slate-400 hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {previewTab === 'video' && (
              <div
                className={`px-3 py-1.5 rounded-lg text-[11px] font-medium border ${
                  episode.video_is_animated
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                }`}
              >
                {episode.video_is_animated
                  ? 'Video final animado (Wan 2.2 + subtítulos)'
                  : 'Vista previa provisional — el video final animado saldrá aquí'}
              </div>
            )}

            {previewTab === 'subs' ? (
              <div className="h-[460px] bg-canvas rounded-xl border border-white/8 flex flex-col overflow-hidden">
                <div className="px-3.5 py-2.5 border-b border-white/8 flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 text-slate-200 font-semibold">
                    <Subtitles className="w-4 h-4 text-amber-400" /> Subtítulos ({episode.subtitles.length})
                  </span>
                  {episode.subtitles_ass_url && (
                    <a
                      href={episode.subtitles_ass_url}
                      download
                      className="inline-flex items-center gap-1 text-sky-400 hover:underline text-[11px]"
                    >
                      <Download className="w-3.5 h-3.5" /> .ass
                    </a>
                  )}
                </div>
                <div className="flex-1 overflow-y-auto p-3 space-y-2">
                  {episode.subtitles.length === 0 ? (
                    <p className="text-xs text-slate-500 text-center py-10">Aún no hay subtítulos generados.</p>
                  ) : (
                    episode.subtitles.map((cue, idx) => (
                      <div key={idx} className="bg-panel border border-white/8 rounded-lg p-2.5">
                        <div className="text-[10px] font-mono text-amber-400 mb-0.5">
                          {cue.start} → {cue.end}
                        </div>
                        <div className="text-xs text-slate-200 leading-relaxed">{cue.text}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            ) : (
              <div className="aspect-[9/16] max-h-[460px] mx-auto bg-[#07090e] rounded-xl border border-white/8 overflow-hidden flex items-center justify-center relative">
                {previewTab === 'video' && episode.master_video_url ? (
                  <video
                    key={episode.master_video_url}
                    src={episode.master_video_url}
                    controls
                    playsInline
                    className="w-full h-full object-contain"
                  />
                ) : previewTab === 'title' && episode.title_card_url ? (
                  <LazyImg src={episode.title_card_url} alt="Tarjeta de título" fit="contain" eager />
                ) : previewTab === 'mosaic' && episode.qa_mosaic_url ? (
                  <LazyImg src={episode.qa_mosaic_url} alt="Mosaico QA" fit="contain" eager />
                ) : (
                  <div className="text-center p-6 text-slate-500">
                    <Sparkles className="w-8 h-8 mx-auto mb-2 opacity-60" />
                    <p className="text-xs">Aún no hay preview para esta vista.</p>
                  </div>
                )}
              </div>
            )}

            {episode.master_video_url && (
              <a
                href={episode.master_video_url}
                download={`EP${String(episode.numero).padStart(3, '0')}.mp4`}
                className="flex items-center justify-center gap-2 w-full py-2 rounded-lg bg-white/5 hover:bg-white/10 border border-white/14 text-slate-200 text-xs font-semibold transition"
              >
                <Download className="w-3.5 h-3.5 text-amber-400" /> Descargar Video 9:16 (.mp4)
              </a>
            )}

            {episode.master_audio_url && (
              <div className="bg-canvas border border-white/8 rounded-xl p-3">
                <div className="text-[11px] font-medium text-slate-400 mb-1.5 flex items-center gap-1.5">
                  <Mic className="w-3.5 h-3.5 text-emerald-400" /> Audio master (narración + música)
                </div>
                <audio src={episode.master_audio_url} controls className="w-full h-9" />
              </div>
            )}
          </div>
        </div>

        {/* Right Stage: 16 Interactive Scene Cards */}
        <div className="xl:col-span-8 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-display font-semibold text-slate-200">
              Escenas del storyboard ({episode.scenes.length})
            </h3>
            <div className="flex items-center gap-2">
              <button
                onClick={() => onAction('generate_storyboard')}
                disabled={!!busyAction || isProducing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-amber-500 hover:text-slate-950 text-amber-300 text-xs font-semibold border border-amber-500/30 transition cursor-pointer disabled:opacity-40"
                title="Genera automáticamente hasta 12 escenas con narración y prompts visuales antes de usar la GPU"
              >
                {busyAction === 'generate_storyboard' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                Generar Storyboard IA
              </button>
            </div>
          </div>

          {episode.scenes.length === 0 ? (
            <div className="card p-10 text-center">
              <p className="text-slate-300 font-medium">Este episodio aún no tiene escenas generadas.</p>
              <p className="text-xs text-slate-500 mt-1">Pulsa «Producir» arriba para comenzar.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              {episode.scenes.map((sc, scIdx) => {
                const showClip = activeClipIdx === sc.index && sc.clip_url
                return (
                  <div
                    key={sc.index}
                    className="card card-hover overflow-hidden flex flex-col"
                  >
                    <div className="relative aspect-[9/14] bg-[#07090e] overflow-hidden group">
                      {showClip ? (
                        <video src={sc.clip_url!} autoPlay loop muted playsInline controls className="w-full h-full object-cover" />
                      ) : sc.lamina_url ? (
                        <>
                          <LazyImg src={sc.lamina_url} alt={`Escena ${sc.index}`} onClick={() => setLightboxIdx(scIdx)} imgClassName="cursor-zoom-in" />
                          <button
                            onClick={() => setLightboxIdx(scIdx)}
                            aria-label="Ampliar lámina"
                            className="absolute bottom-2 right-2 p-1.5 rounded-lg bg-black/70 text-slate-200 opacity-0 group-hover:opacity-100 transition cursor-pointer"
                          >
                            <Maximize2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      ) : (
                        <div className="w-full h-full flex flex-col items-center justify-center text-xs text-slate-500 gap-2">
                          <span>Pendiente #{sc.index}</span>
                        </div>
                      )}

                      <div className="absolute top-2 left-2 flex items-center gap-1.5">
                        <span className="px-2 py-0.5 rounded-md bg-black/75 backdrop-blur text-amber-300 font-display font-bold text-xs border border-white/10 tabular-nums">
                          #{String(sc.index).padStart(2, '0')}
                        </span>
                        {sc.duration_s && (
                          <span className="px-2 py-0.5 rounded-md bg-black/75 backdrop-blur text-slate-200 text-[11px] border border-white/10 tabular-nums">
                            {sc.duration_s}s
                          </span>
                        )}
                      </div>

                      {sc.has_clip ? (
                        <button
                          onClick={() => setActiveClipIdx(showClip ? null : sc.index)}
                          className="absolute top-2 right-2 px-2 py-1 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Film className="w-3 h-3" /> {showClip ? 'Foto' : 'Clip'}
                        </button>
                      ) : (
                        <span className="absolute top-2 right-2 px-2 py-0.5 rounded-md bg-black/75 text-slate-400 text-[10px] border border-white/10">
                          Sin animar
                        </span>
                      )}
                    </div>

                    <div className="p-3 flex-1 flex flex-col justify-between gap-2.5">
                      <p className="text-xs text-slate-200 leading-relaxed line-clamp-3">{sc.narration}</p>

                      <div className="flex items-center justify-between gap-1.5 pt-2 border-t border-white/8">
                        <div className="flex flex-wrap gap-1 min-w-0">
                          {sc.characters.map((c) => (
                            <span key={c} className="text-[10px] px-1.5 py-0.5 rounded bg-white/6 text-slate-300">
                              {c}
                            </span>
                          ))}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            onClick={() => {
                              setEditScene(sc)
                              setEditNarr(sc.narration)
                              setEditImgP(sc.image_prompt)
                              setEditVidP(sc.video_prompt)
                            }}
                            disabled={!!busyAction || isProducing}
                            title="Editar narración y prompts de esta escena"
                            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 text-[11px] font-semibold transition cursor-pointer disabled:opacity-40 border border-white/14"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          <button
                            onClick={() => onAction('retry_scene', { scene_num: sc.index })}
                            disabled={!!busyAction || isProducing}
                            title="Rehacer esta escena y continuar desde aquí"
                            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white/5 hover:bg-sky-500 hover:text-slate-950 text-slate-300 text-[11px] font-semibold transition cursor-pointer disabled:opacity-40 border border-white/14"
                          >
                            <RotateCcw className="w-3 h-3" /> Rehacer
                          </button>
                          <button
                            onClick={() => {
                              setReviseScene(sc)
                              setFeedback('')
                            }}
                            disabled={!!busyAction || isProducing}
                            className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white/5 hover:bg-amber-500 hover:text-slate-950 text-slate-200 text-[11px] font-semibold transition cursor-pointer disabled:opacity-40 border border-white/14"
                          >
                            <Wrench className="w-3 h-3" /> Corregir
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>

      {/* Fullscreen Lightbox for Scene Inspection */}
      {lightboxScene && lightboxScene.lamina_url && (
        <div
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setLightboxIdx(null)}
        >
          <div className="relative max-w-2xl w-full flex flex-col items-center gap-3" onClick={(e) => e.stopPropagation()}>
            <div className="w-full flex items-center justify-between text-xs text-slate-300">
              <span className="font-display font-bold text-amber-300">
                Escena #{String(lightboxScene.index).padStart(2, '0')} / {episode.scenes.length}
              </span>
              <button onClick={() => setLightboxIdx(null)} className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <img
              src={lightboxScene.lamina_url}
              alt={`Escena ${lightboxScene.index}`}
              className="max-h-[78vh] rounded-xl border border-white/15 object-contain"
            />
            <p className="text-xs text-slate-300 text-center max-w-lg">{lightboxScene.narration}</p>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setLightboxIdx((prev) => (prev !== null ? Math.max(0, prev - 1) : null))}
                disabled={lightboxIdx === 0}
                className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs disabled:opacity-30 cursor-pointer"
              >
                ← Anterior
              </button>
              <button
                onClick={() => {
                  setLightboxIdx(null)
                  setReviseScene(lightboxScene)
                  setFeedback('')
                }}
                className="px-3 py-1.5 rounded-lg bg-amber-500 text-slate-950 font-semibold text-xs cursor-pointer"
              >
                Corregir esta escena
              </button>
              <button
                onClick={() => setLightboxIdx((prev) => (prev !== null ? Math.min(episode.scenes.length - 1, prev + 1) : null))}
                disabled={lightboxIdx === episode.scenes.length - 1}
                className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs disabled:opacity-30 cursor-pointer"
              >
                Siguiente →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Selective Discard Modal (Videos / Images / Audio / Subs / All) */}
      {discardOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="card max-w-md w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-lg text-white">
                ¿Qué deseas desechar del EP {String(episode.numero).padStart(3, '0')}?
              </h3>
              <button onClick={() => setDiscardOpen(false)} className="p-1 text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-400">
              Elige borrar únicamente el tipo de archivo que quieras rehacer (conservando el resto), o eliminar el episodio completo.
            </p>
            <div className="space-y-2">
              {[
                {
                  scope: 'videos' as const,
                  exists: episode.disk.clips > 0 || Boolean(episode.master_video_url),
                  title: `🎬 Solo Videos (${episode.disk.clips} clips + .mp4)`,
                  desc: 'Conserva audios, láminas y storyboard intactos',
                  cls: 'bg-white/5 hover:bg-amber-500/20 border-white/14 text-white',
                },
                {
                  scope: 'images' as const,
                  exists: episode.disk.laminas > 0 || Boolean(episode.qa_mosaic_url),
                  title: `🖼️ Solo Imágenes (${episode.disk.laminas} láminas + mosaico)`,
                  desc: 'Conserva audios y storyboard',
                  cls: 'bg-white/5 hover:bg-sky-500/20 border-white/14 text-white',
                },
                {
                  scope: 'audio' as const,
                  exists: episode.disk.audios > 0 || Boolean(episode.master_audio_url),
                  title: `🎧 Solo Audios (${episode.disk.audios} voces + MP3 master)`,
                  desc: 'Conserva láminas y storyboard',
                  cls: 'bg-white/5 hover:bg-emerald-500/20 border-white/14 text-white',
                },
                {
                  scope: 'subs' as const,
                  exists: Boolean(episode.subtitles_ass_url) || (episode.subtitles && episode.subtitles.length > 0),
                  title: '💬 Solo Subtítulos (.ass)',
                  desc: 'Conserva audios, láminas y videos',
                  cls: 'bg-white/5 hover:bg-white/10 border-white/14 text-white',
                },
                {
                  scope: 'all' as const,
                  exists: episode.disk.exists,
                  title: '💣 Desechar TODO',
                  desc: 'Elimina todos los archivos existentes y reinicia a PENDIENTE',
                  cls: 'bg-rose-500/15 hover:bg-rose-600 border-rose-500/40 text-rose-200 hover:text-white',
                },
              ]
                .filter((opt) => opt.exists)
                .map((opt) => (
                  <button
                    key={opt.scope}
                    disabled={!!discardingScope}
                    onClick={async () => {
                      setDiscardingScope(opt.scope)
                      try {
                        await onAction('discard', { scope: opt.scope })
                        setDiscardOpen(false)
                      } finally {
                        setDiscardingScope(null)
                      }
                    }}
                    className={`w-full text-left px-3.5 py-2.5 rounded-xl border transition cursor-pointer disabled:opacity-50 flex items-center justify-between gap-2 ${opt.cls}`}
                  >
                    <div>
                      <div className="text-xs font-bold">{opt.title}</div>
                      <div className="text-[11px] opacity-75 mt-0.5">{opt.desc}</div>
                    </div>
                    {discardingScope === opt.scope && <Loader2 className="w-4 h-4 animate-spin shrink-0 text-amber-300" />}
                  </button>
                ))}
            </div>
            <div className="flex justify-end pt-1">
              <button
                onClick={() => setDiscardOpen(false)}
                disabled={!!discardingScope}
                className="px-4 py-2 rounded-lg bg-canvas text-slate-300 text-xs font-medium cursor-pointer disabled:opacity-40"
              >
                {discardingScope ? 'Desechando y verificando...' : 'Cancelar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Inline Scene Script & Prompt Editor Modal */}
      {editScene && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="card max-w-xl w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-lg text-white">
                Editar Guion y Prompts · Escena #{String(editScene.index).padStart(2, '0')}
              </h3>
              <button onClick={() => setEditScene(null)} className="p-1 text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-xs text-slate-400 block mb-1">Narración (español)</label>
                <textarea
                  rows={2}
                  value={editNarr}
                  onChange={(e) => setEditNarr(e.target.value)}
                  className="w-full bg-canvas border field p-2.5 text-sm text-slate-100"
                />
              </div>
              <div>
                <label className="text-xs text-slate-400 block mb-1">Prompt visual de lámina (Qwen-Image)</label>
                <textarea
                  rows={3}
                  value={editImgP}
                  onChange={(e) => setEditImgP(e.target.value)}
                  className="w-full bg-canvas border field p-2.5 text-xs text-slate-200"
                />
              </div>
              <div>
                <label className="text-xs text-slate-400 block mb-1">Prompt de animación (Wan 2.2)</label>
                <textarea
                  rows={2}
                  value={editVidP}
                  onChange={(e) => setEditVidP(e.target.value)}
                  className="w-full bg-canvas border field p-2.5 text-xs text-slate-200"
                />
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <button onClick={() => setEditScene(null)} className="px-4 py-2 rounded-lg bg-white/5 text-slate-300 text-xs font-medium cursor-pointer border border-white/14">
                Cancelar
              </button>
              <button
                onClick={async () => {
                  setSavingScene(true)
                  try {
                    await onUpdateScene(editScene.index, { narration: editNarr, image_prompt: editImgP, video_prompt: editVidP })
                    setEditScene(null)
                  } finally {
                    setSavingScene(false)
                  }
                }}
                disabled={savingScene}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white/5 hover:bg-white/10 text-white text-xs font-semibold border border-white/14 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" /> Solo guardar
              </button>
              <button
                onClick={async () => {
                  setSavingScene(true)
                  try {
                    const idx = editScene.index
                    await onUpdateScene(idx, { narration: editNarr, image_prompt: editImgP, video_prompt: editVidP })
                    setEditScene(null)
                    await onAction('retry_scene', { scene_num: idx })
                  } finally {
                    setSavingScene(false)
                  }
                }}
                disabled={savingScene}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" /> Guardar y rehacer escena
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Scene Revision Modal */}
      {reviseScene && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="card max-w-lg w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-bold text-lg text-white">
                Corregir Escena #{String(reviseScene.index).padStart(2, '0')}
              </h3>
              <button onClick={() => setReviseScene(null)} className="p-1 text-slate-400 hover:text-white cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-400">
              Se eliminará automáticamente el asset anterior (lámina y clip #{reviseScene.index}) y se regenerará con tus indicaciones.
            </p>
            <div className="bg-canvas border border-white/8 rounded-xl p-3 text-xs text-slate-300">
              «{reviseScene.narration}»
            </div>
            <textarea
              rows={3}
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
              placeholder="Ej: Solo debe aparecer un personaje (no dos), mirando a la cámara desde la izquierda..."
              className="w-full bg-canvas border field p-3 text-sm text-slate-100 placeholder:text-slate-500"
            />
            <div className="flex justify-end gap-2">
              <button onClick={() => setReviseScene(null)} className="px-4 py-2 rounded-lg bg-white/5 text-slate-300 text-xs font-medium cursor-pointer border border-white/14">
                Cancelar
              </button>
              <button
                onClick={submitRevision}
                disabled={!feedback.trim() || !!busyAction}
                className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-40"
              >
                Borrar viejo y regenerar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
