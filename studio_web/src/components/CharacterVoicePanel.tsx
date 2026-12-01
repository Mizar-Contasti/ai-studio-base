// Voz de un personaje (Estudio › Personajes › Voz): qué voz de la biblioteca del proyecto usa, cómo debe sonar,
// velocidad, tono, muestras en español e inglés y aprobación. También se le puede crear una voz nueva aquí mismo,
// diseñada con una descripción o importada de una grabación.
import React, { useEffect, useMemo, useState } from 'react'
import { CheckCircle2, Loader2, Mic, Plus, Save, Upload, Volume2 } from 'lucide-react'
import { api, type CastCharacter, type CastCharacterInput, type PromptTemplate, type VoiceItem } from '../api'
import { Field, areaCls, btnGhost, btnOutline, btnPrimary, inputCls } from './ui/controls'
import { Select } from './ui/Select'
import { TabRow } from './ui/PageChrome'

type Draft = Pick<CastCharacterInput, 'descripcion' | 'voz' | 'velocidad' | 'tono' | 'muestra_es' | 'muestra_en'>
const toDraft = (c: CastCharacter): Draft => ({
  descripcion: c.descripcion,
  voz: c.voz,
  velocidad: c.velocidad,
  tono: c.tono,
  muestra_es: c.muestras.es.texto,
  muestra_en: c.muestras.en.texto,
})

export function CharacterVoicePanel({
  projectId,
  slug,
  name,
  cast,
  voices,
  onCastChanged,
  onVoiceCreated,
  onNotify,
  onError,
}: {
  projectId: string
  slug: string
  name: string
  cast: CastCharacter | null
  voices: VoiceItem[]
  onCastChanged: (c: CastCharacter) => void
  onVoiceCreated: (v: VoiceItem) => void
  onNotify: (m: string) => void
  onError: (e: unknown) => void
}) {
  const [draft, setDraft] = useState<Draft | null>(cast ? toDraft(cast) : null)
  const [working, setWorking] = useState<string | null>(null)
  const [newMode, setNewMode] = useState<'disenar' | 'importar'>('disenar')
  const [design, setDesign] = useState<{ instruccion: string; texto: string; genero: string; idioma: 'es' | 'en' }>({ instruccion: '', texto: '', genero: '', idioma: 'es' })
  // Plantillas de voz (Audio › Plantillas de voz): las del proyecto y el catálogo del sistema (acentos, criaturas…)
  const [plantillasVoz, setPlantillasVoz] = useState<PromptTemplate[]>([])
  useEffect(() => {
    api
      .listTemplates(projectId, 'voz')
      .then((r) => setPlantillasVoz([...r.plantillas, ...(r.sistema || [])]))
      .catch(() => setPlantillasVoz([]))
  }, [projectId])
  const usarPlantilla = (id: string) => {
    const t = plantillasVoz.find((x) => x.id === id)
    if (!t) return
    setDesign((d) => ({ instruccion: t.prompt, texto: t.texto || d.texto, genero: t.genero || d.genero, idioma: t.idioma === 'en' ? 'en' : 'es' }))
    onNotify(`Plantilla «${t.titulo}»: revisa el texto de la toma${t.idioma === 'en' ? ' (en inglés)' : ''} y pulsa Diseñar voz`)
  }
  const [upFile, setUpFile] = useState<File | null>(null)

  useEffect(() => {
    setDraft(cast ? toDraft(cast) : null)
  }, [cast])

  const run = async (key: string, fn: () => Promise<void>) => {
    setWorking(key)
    try {
      await fn()
    } catch (e) {
      onError(e)
    } finally {
      setWorking(null)
    }
  }

  const dirty = useMemo(() => {
    if (!cast || !draft) return false
    const o = toDraft(cast)
    return (Object.keys(draft) as (keyof Draft)[]).some((k) => draft[k] !== o[k])
  }, [cast, draft])
  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d))
  const currentVoice = voices.find((v) => v.slug === draft?.voz)

  const giveVoice = () =>
    run('give', async () => {
      onCastChanged((await api.putCastCharacter(projectId, slug, { nombre: name })).personaje)
      onNotify(`${name} ya puede tener voz: elígela o créala abajo`)
    })
  const save = () =>
    run('save', async () => {
      if (!draft) return
      onCastChanged((await api.putCastCharacter(projectId, slug, draft)).personaje)
      onNotify(`${name}: guardado`)
    })
  const sample = (idioma: 'es' | 'en') =>
    run(`sample:${idioma}`, async () => {
      if (dirty && draft) onCastChanged((await api.putCastCharacter(projectId, slug, draft)).personaje)
      const r = await api.castSample(projectId, slug, idioma)
      onCastChanged(r.personaje)
      onNotify(`${name}: muestra ${idioma.toUpperCase()} lista (${r.duracion}s, ${r.gen_sec}s de GPU)`)
    })
  const approve = (aprobada: boolean) =>
    run('approve', async () => {
      onCastChanged((await api.approveCast(projectId, slug, aprobada)).personaje)
      onNotify(aprobada ? `${name}: voz aprobada` : `${name}: aprobación retirada`)
    })

  // Voz nueva para este personaje: se guarda en la biblioteca del proyecto con su nombre y queda elegida
  const voiceSlug = voices.some((v) => v.slug === slug) ? `${slug}_${voices.filter((v) => v.slug.startsWith(slug)).length + 1}` : slug
  const useNewVoice = async (v: VoiceItem) => {
    onVoiceCreated(v)
    const base = cast ? draft || toDraft(cast) : null
    const r = await api.putCastCharacter(projectId, slug, { ...(base || {}), nombre: name, voz: v.slug })
    onCastChanged(r.personaje)
  }
  const makeDesign = () =>
    run('design', async () => {
      const r = await api.designVoice(projectId, { nombre: name, slug: voiceSlug, instruccion: design.instruccion, texto: design.texto, genero: design.genero, idioma: design.idioma })
      await useNewVoice(r.voice)
      setDesign({ instruccion: '', texto: '', genero: '', idioma: 'es' })
      onNotify(`Voz de ${name} diseñada en ${r.gen_sec}s y asignada: genera la muestra para escucharla`)
    })
  const upload = () =>
    run('upload', async () => {
      if (!upFile) return
      const r = await api.uploadVoice(projectId, upFile, { nombre: name, slug: voiceSlug, genero: design.genero })
      await useNewVoice(r.voice)
      setUpFile(null)
      onNotify(r.aviso || `Toma importada (${r.voice.duracion}s) y asignada a ${name}`)
    })

  return (
    <div className="space-y-4">
      {!cast || !draft ? (
        <div className="card p-6 flex flex-col items-center text-center gap-2">
          <Mic className="w-10 h-10 text-slate-400" />
          <div className="text-sm font-semibold text-slate-200">{name} aún no tiene voz</div>
          <div className="text-xs text-slate-400 max-w-md">Dale voz para elegir una de la biblioteca del proyecto o crearle una nueva.</div>
          <button className={`${btnOutline} mt-2`} disabled={!!working} onClick={giveVoice}>
            {working === 'give' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Darle voz
          </button>
        </div>
      ) : (
        <div className="card p-5 space-y-5" data-tone={cast.aprobada ? 'ok' : undefined}>
          <div className="flex items-center justify-between gap-2">
            <div className="text-[13px] font-bold text-slate-100">Voz de {name}</div>
            {cast.aprobada ? (
              <span className="px-2 h-6 rounded-full bg-emerald-500/15 text-emerald-300 text-[11px] font-semibold inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> Aprobada
              </span>
            ) : (
              <span className="px-2 h-6 rounded-full border border-amber-500/50 text-amber-500 text-[11px] font-semibold inline-flex items-center">Sin aprobar</span>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-5">
            <Field label="Voz de la biblioteca" hint={currentVoice ? [currentVoice.genero, currentVoice.idioma, `${currentVoice.duracion}s`].filter(Boolean).join(' · ') : 'Elige una o crea una nueva abajo.'}>
              <Select
                ariaLabel={`Voz de ${name}`}
                placeholder="Elegir voz…"
                value={draft.voz}
                onChange={(v) => set({ voz: v })}
                options={voices.map((v) => ({ value: v.slug, label: v.nombre, hint: [v.genero, v.idioma].filter(Boolean).join(' · ') }))}
              />
            </Field>
            <div>{currentVoice?.audio_url && <audio controls src={currentVoice.audio_url} className="w-full h-10" />}</div>
          </div>
          <Field label="Cómo debe sonar">
            <textarea rows={2} className={areaCls} value={draft.descripcion} onChange={(e) => set({ descripcion: e.target.value })} />
          </Field>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block">
              <span className="flex justify-between text-[11px] font-semibold text-slate-400">
                Velocidad <span className="tabular-nums text-amber-500">{draft.velocidad.toFixed(2)}</span>
              </span>
              <input type="range" min={0.6} max={1.5} step={0.02} value={draft.velocidad} onChange={(e) => set({ velocidad: +e.target.value })} className="w-full accent-amber-500" />
            </label>
            <label className="block">
              <span className="flex justify-between text-[11px] font-semibold text-slate-400">
                Tono{' '}
                <span className="tabular-nums text-amber-500">
                  {draft.tono > 0 ? '+' : ''}
                  {draft.tono.toFixed(1)} st
                </span>
              </span>
              <input type="range" min={-6} max={6} step={0.5} value={draft.tono} onChange={(e) => set({ tono: +e.target.value })} className="w-full accent-amber-500" />
            </label>
          </div>
          {(['es', 'en'] as const).map((lang) => (
            <div key={lang} className="space-y-1.5">
              <div className="flex gap-2 items-end">
                <Field label={`Muestra en ${lang === 'es' ? 'español' : 'inglés'}`} className="flex-1">
                  <input
                    className={inputCls}
                    value={lang === 'es' ? draft.muestra_es : draft.muestra_en}
                    onChange={(e) => set(lang === 'es' ? { muestra_es: e.target.value } : { muestra_en: e.target.value })}
                  />
                </Field>
                <button className={`${btnGhost} h-10`} disabled={!!working || !draft.voz} onClick={() => sample(lang)}>
                  {working === `sample:${lang}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Volume2 className="w-3.5 h-3.5" />} Generar
                </button>
              </div>
              {cast.muestras[lang].url && !dirty && <audio controls src={cast.muestras[lang].url!} className="w-full h-8" />}
            </div>
          ))}
          <div className="flex flex-wrap gap-2 pt-1">
            <button className={btnGhost} disabled={!!working || !dirty} onClick={save}>
              <Save className="w-3.5 h-3.5" /> Guardar
            </button>
            {cast.aprobada ? (
              <button className={btnGhost} disabled={!!working} onClick={() => approve(false)}>
                Quitar aprobación
              </button>
            ) : (
              <button
                className={btnPrimary}
                disabled={!!working || dirty || !cast.voz_existe || !cast.muestras.es.url}
                title={!cast.muestras.es.url ? 'Genera y escucha antes la muestra en español' : ''}
                onClick={() => approve(true)}
              >
                <CheckCircle2 className="w-3.5 h-3.5" /> Aprobar voz
              </button>
            )}
          </div>
        </div>
      )}

      {cast && (
        <div className="card p-5 space-y-4">
          <div>
            <div className="text-[13px] font-bold text-slate-100">Crear una voz nueva para {name}</div>
            <p className="text-xs text-slate-400">Se guarda en la biblioteca de este proyecto y queda asignada a {name}.</p>
          </div>
          <div className="border-b border-white/8">
            <TabRow
              active={newMode}
              onChange={(k) => setNewMode(k as 'disenar' | 'importar')}
              tabs={[
                { key: 'disenar', label: 'Diseñar con una descripción', icon: <Mic /> },
                { key: 'importar', label: 'Importar una grabación', icon: <Upload /> },
              ]}
            />
          </div>
          {newMode === 'disenar' ? (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_180px] gap-4">
                <Field label="Plantilla de voz" hint="Acentos, criaturas y personajes listos (Audio › Plantillas de voz).">
                  <Select
                    value=""
                    onChange={usarPlantilla}
                    options={plantillasVoz.map((t) => ({
                      value: t.id,
                      label: t.titulo,
                      hint: t.idioma === 'en' ? 'toma en inglés' : 'toma en español',
                      group: t.sistema ? t.categoria || 'Del sistema' : 'Del proyecto',
                    }))}
                    placeholder={plantillasVoz.length ? 'Usar una plantilla…' : 'Sin plantillas'}
                    disabled={!plantillasVoz.length}
                    ariaLabel="Plantilla de voz"
                  />
                </Field>
                <Field label="Idioma de la toma">
                  <Select
                    value={design.idioma}
                    onChange={(v) => setDesign({ ...design, idioma: v as 'es' | 'en' })}
                    options={[
                      { value: 'es', label: 'Español' },
                      { value: 'en', label: 'Inglés' },
                    ]}
                    ariaLabel="Idioma de la toma"
                  />
                </Field>
              </div>
              <Field label="Cómo suena (mejor en inglés)" hint="Acento, edad, timbre, ritmo y personalidad. Ej: man speaking Spanish with a strong Indian accent, warm, lively">
                <textarea rows={2} className={areaCls} value={design.instruccion} onChange={(e) => setDesign({ ...design, instruccion: e.target.value })} />
              </Field>
              <Field label="Lo que dice la toma (10–15 s)" hint="En el idioma de la toma. Mejor con frases del propio personaje: el acento sale de aquí.">
                <textarea rows={2} className={areaCls} value={design.texto} onChange={(e) => setDesign({ ...design, texto: e.target.value })} />
              </Field>
              <button className={btnPrimary} disabled={!!working || !design.instruccion.trim() || design.texto.trim().length < 20} onClick={makeDesign}>
                {working === 'design' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Mic className="w-4 h-4" />} Diseñar voz
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-slate-400">Una grabación limpia de 10–20 s (wav, mp3, m4a, ogg). Se recorta y se transcribe sola. Usa solo voces de quien haya dado permiso.</p>
              <input type="file" accept="audio/*,.wav,.mp3,.m4a,.ogg,.opus,.flac" className="text-xs text-slate-300" onChange={(e) => setUpFile(e.target.files?.[0] || null)} />
              <div>
                <button className={btnPrimary} disabled={!!working || !upFile} onClick={upload}>
                  {working === 'upload' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />} Importar toma
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
