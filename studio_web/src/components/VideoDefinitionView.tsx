// Estudio › Video: la definición de los videos del proyecto (formato, voz de narración y estilo visual).
// La voz de narración se elige entre las voces del propio proyecto (se crean en Personajes).
import React, { useEffect, useMemo, useState } from 'react'
import { Loader2, Save } from 'lucide-react'
import { api, type StudioProject, type VoiceItem } from '../api'
import { PageActions } from './ui/PageChrome'
import { Field, areaCls, btnPrimary } from './ui/controls'
import { Select, type SelectOption } from './ui/Select'

export function VideoDefinitionView({ project, onSave }: { project: StudioProject; onSave: (payload: Record<string, unknown>) => Promise<void> }) {
  const initial = useMemo(
    () => ({ aspect: project.aspect || '9:16', voice: project.voice || '', style_prompt: project.style_prompt || '' }),
    [project],
  )
  const [form, setForm] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [voices, setVoices] = useState<VoiceItem[] | null>(null)
  const dirty = JSON.stringify(form) !== JSON.stringify(initial)

  useEffect(() => {
    let alive = true
    api
      .listVoices(project.id)
      .then((r) => alive && setVoices(r.voices || []))
      .catch(() => alive && setVoices([]))
    return () => {
      alive = false
    }
  }, [project.id])

  const voiceOptions = useMemo<SelectOption[]>(() => {
    const opts: SelectOption[] = (voices || []).map((v) => ({
      value: v.slug,
      label: v.nombre || v.slug,
      hint: [v.genero, v.idioma].filter(Boolean).join(' · ') || undefined,
    }))
    // La voz guardada ya no está en la biblioteca: se muestra igual para que se vea qué hay elegido.
    if (form.voice && voices && !voices.some((v) => v.slug === form.voice)) {
      opts.unshift({ value: form.voice, label: form.voice, hint: 'no está en la biblioteca' })
    }
    return opts
  }, [voices, form.voice])

  const noVoices = voices !== null && voiceOptions.length === 0

  const save = async () => {
    setSaving(true)
    try {
      await onSave(form)
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <PageActions>
        <button className={btnPrimary} disabled={saving || !dirty} onClick={save}>
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Guardar cambios
        </button>
      </PageActions>
      <div className="card p-6 max-w-4xl space-y-6">
        <div>
          <div className="text-[13px] font-bold text-slate-100">Definición del video</div>
          <p className="text-xs text-slate-400">Cómo salen los episodios de este proyecto. Se aplica a los próximos que se produzcan.</p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-5">
          <Field label="Formato">
            <Select
              ariaLabel="Formato"
              value={form.aspect}
              onChange={(v) => setForm({ ...form, aspect: v })}
              options={[
                { value: '9:16', label: 'Vertical 9:16 (Reels, TikTok, Shorts)' },
                { value: '16:9', label: 'Horizontal 16:9 (YouTube)' },
              ]}
            />
          </Field>
          <Field label="Voz de narración" hint="Una voz de la biblioteca de este proyecto; narra los episodios.">
            <Select
              ariaLabel="Voz de narración"
              value={form.voice}
              onChange={(v) => setForm({ ...form, voice: v })}
              options={voiceOptions}
              disabled={voices === null || noVoices}
              placeholder={voices === null ? 'Cargando voces…' : noVoices ? 'Sin voces: crea una en Personajes' : 'Elegir voz…'}
            />
          </Field>
        </div>
        <Field label="Estilo visual (prompt maestro)" hint="Se añade a los prompts de imagen de este proyecto.">
          <textarea rows={5} className={areaCls} value={form.style_prompt} onChange={(e) => setForm({ ...form, style_prompt: e.target.value })} />
        </Field>
      </div>
    </>
  )
}
