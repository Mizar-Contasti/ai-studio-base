// Ajustes que abre el engranaje del selector de proyecto: pestañas con icono.
//   General: nombre, descripción, secciones y carpetas del proyecto.
//   Acceso:  dominio, cuentas de Google y PIN; vale para todo el estudio.
// Lo de producción de video (formato, narración, estilo) está en Estudio › Video.
import React, { useMemo, useState } from 'react'
import { FolderOpen, KeyRound, Loader2, Save, SlidersHorizontal } from 'lucide-react'
import type { ProjectModules, StudioProject } from '../api'
import { PageActions, PageTabs } from './ui/PageChrome'
import { Field, SwitchRow, areaCls, btnPrimary, inputCls } from './ui/controls'
import { DEFAULT_MODULES, SECTION_META } from './projectTemplates'
import { WorkspaceForm } from './WorkspaceSettingsView'

type Tab = 'general' | 'acceso'

export function ProjectSettingsView({
  project,
  tab,
  onTabChange,
  onSave,
  domain,
  googleClientId,
  allowedEmails,
  onSaveAccess,
}: {
  project: StudioProject
  tab?: string
  onTabChange: (t: string) => void
  onSave: (payload: Record<string, unknown>) => Promise<void>
  domain: string
  googleClientId: string
  allowedEmails: string[]
  onSaveAccess: (payload: Record<string, unknown>) => Promise<void>
}) {
  const current: Tab = tab === 'acceso' ? tab : 'general'
  const initial = useMemo(
    () => ({
      name: project.name || '',
      tagline: project.tagline || '',
      modulos: { ...DEFAULT_MODULES, ...(project.modulos || {}) } as ProjectModules,
    }),
    [project],
  )
  const [form, setForm] = useState(initial)
  const [saving, setSaving] = useState(false)
  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm((f) => ({ ...f, [k]: v }))
  const dirty = JSON.stringify(form) !== JSON.stringify(initial)

  const save = async () => {
    if (!form.name.trim()) return
    setSaving(true)
    try {
      await onSave({ ...form, name: form.name.trim(), tagline: form.tagline.trim() })
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <PageTabs
        label="Ajustes"
        active={current}
        onChange={onTabChange}
        tabs={[
          { key: 'general', label: 'General', icon: <SlidersHorizontal /> },
          { key: 'acceso', label: 'Acceso', icon: <KeyRound /> },
        ]}
      />
      {current !== 'acceso' && (
        <PageActions>
          <button className={btnPrimary} disabled={saving || !dirty || !form.name.trim()} onClick={save}>
            {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} Guardar cambios
          </button>
        </PageActions>
      )}

      {current === 'acceso' ? (
        <WorkspaceForm domain={domain} googleClientId={googleClientId} allowedEmails={allowedEmails} onSave={onSaveAccess} />
      ) : (
        <div className="card p-6 max-w-4xl space-y-6">
          {current === 'general' && (
            <>
              <Field label="Nombre del proyecto" required>
                <input className={inputCls} value={form.name} onChange={(e) => set('name', e.target.value)} />
              </Field>
              <Field label="Descripción (opcional)">
                <textarea rows={3} className={areaCls} value={form.tagline} onChange={(e) => set('tagline', e.target.value)} />
              </Field>
              <div>
                <div className="text-[13px] font-bold text-slate-100">Secciones del proyecto</div>
                <p className="text-xs text-slate-400">Lo que produce este proyecto. Cada sección activa aparece en la barra lateral.</p>
                <div className="mt-2">
                  {SECTION_META.map((s) => (
                    <SwitchRow
                      key={s.key}
                      icon={s.icon}
                      title={s.label}
                      description={s.desc}
                      checked={Boolean(form.modulos[s.key])}
                      onChange={(v) => set('modulos', { ...form.modulos, [s.key]: v })}
                    />
                  ))}
                </div>
              </div>
              <div className="rounded-xl bg-sunken/70 border border-white/6 p-3.5 space-y-1 text-xs text-slate-400">
                <div className="flex items-center gap-1.5 font-semibold text-slate-300">
                  <FolderOpen className="w-3.5 h-3.5 text-amber-500" /> Carpetas del proyecto
                </div>
                <div>
                  Proyecto: <code className="text-slate-300">{project.local_dir}</code>
                </div>
                {project.episodes_dir && (
                  <div>
                    Episodios: <code className="text-slate-300">{project.episodes_dir}</code>
                  </div>
                )}
                {project.characters_dir && (
                  <div>
                    Personajes: <code className="text-slate-300">{project.characters_dir}</code>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </>
  )
}
