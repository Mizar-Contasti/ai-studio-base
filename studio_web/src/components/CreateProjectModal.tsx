// Crear un proyecto nuevo: modal ancho. Arriba se elige el tipo con tarjetas-opción; luego nombre (obligatorio),
// descripción, formato y secciones. «Crear» no se activa sin nombre. La voz de narración se elige después
// (Estudio › Video), cuando el proyecto ya tiene voces propias.
import React, { useEffect, useRef, useState } from 'react'
import { Check, FolderPlus, Loader2 } from 'lucide-react'
import type { ProjectModules } from '../api'
import { Modal } from './ui/Modal'
import { Select } from './ui/Select'
import { Field, btnPrimary, btnText, inputCls } from './ui/controls'
import { SECTION_META, TEMPLATES } from './projectTemplates'

export interface NewProjectPayload {
  name: string
  tagline: string
  aspect: string
  modulos: ProjectModules
}

export function CreateProjectModal({ open, onClose, onCreate }: { open: boolean; onClose: () => void; onCreate: (p: NewProjectPayload) => Promise<void> }) {
  const [tpl, setTpl] = useState(TEMPLATES[0].id)
  const [modulos, setModulos] = useState<ProjectModules>({ ...TEMPLATES[0].modulos })
  const [name, setName] = useState('')
  const [tagline, setTagline] = useState('')
  const [aspect, setAspect] = useState('9:16')
  const [creating, setCreating] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) setTimeout(() => nameRef.current?.focus(), 50)
  }, [open])

  const create = async () => {
    if (!name.trim()) return
    setCreating(true)
    try {
      await onCreate({ name: name.trim(), tagline: tagline.trim(), aspect, modulos })
      setName('')
      setTagline('')
      onClose()
    } finally {
      setCreating(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      shape="wide"
      title="Crear un proyecto nuevo"
      footer={
        <>
          <button type="button" className={btnText} onClick={onClose}>
            Cancelar
          </button>
          <button type="button" className={btnPrimary} disabled={creating || !name.trim()} onClick={create}>
            {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : <FolderPlus className="w-4 h-4" />} Crear proyecto
          </button>
        </>
      }
    >
      <div className="space-y-5">
        <div>
          <div className="text-[13px] font-bold text-slate-100">Tipo de proyecto</div>
          <p className="text-xs text-slate-400">Cada proyecto es independiente: sus voces, personajes y archivos son solo suyos. Luego puedes cambiar sus secciones.</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {TEMPLATES.map((t) => {
            const on = tpl === t.id
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setTpl(t.id)
                  setModulos({ ...t.modulos })
                }}
                aria-pressed={on}
                className={`text-left rounded-[30px] p-4 flex flex-col gap-2.5 transition cursor-pointer ${
                  on
                    ? 'border-2 border-amber-500 bg-amber-500/10 shadow-[0_0_16px] shadow-amber-500/25'
                    : 'border border-amber-500/22 bg-white/6 hover:border-amber-500/40'
                }`}
              >
                <span className="w-12 h-12 rounded-2xl bg-amber-500/8 text-amber-500 inline-flex items-center justify-center [&>svg]:w-6 [&>svg]:h-6">
                  {t.icon}
                </span>
                <span className={`text-sm font-bold ${on ? 'text-amber-500' : 'text-slate-100'}`}>{t.label}</span>
                <span className="text-[11px] leading-snug text-slate-400">{t.desc}</span>
              </button>
            )
          })}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-4 gap-y-5 pt-1">
          <Field label="Nombre del proyecto" required>
            <input ref={nameRef} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ej. Mi serie animada" />
          </Field>
          <Field label="Descripción (opcional)">
            <input className={inputCls} value={tagline} onChange={(e) => setTagline(e.target.value)} placeholder="Ej. Shorts animados 9:16 con narración" />
          </Field>
          {modulos.video && (
            <Field label="Formato" hint="La voz de narración se elige luego en Estudio › Video, entre las voces del proyecto.">
              <Select ariaLabel="Formato" value={aspect} onChange={setAspect} options={[{ value: '9:16', label: 'Vertical 9:16 (Reels, TikTok, Shorts)' }, { value: '16:9', label: 'Horizontal 16:9 (YouTube)' }]} />
            </Field>
          )}
        </div>

        <div className="space-y-2">
          <div className="text-[11px] font-semibold text-slate-400">Secciones del proyecto</div>
          <div className="flex flex-wrap gap-2">
            {SECTION_META.map((s) => {
              const on = Boolean(modulos[s.key])
              return (
                <button
                  key={s.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setModulos((m) => ({ ...m, [s.key]: !m[s.key] }))}
                  className={`h-8 px-3 rounded-lg border inline-flex items-center gap-1.5 text-xs font-semibold transition cursor-pointer [&>svg]:w-3.5 [&>svg]:h-3.5 ${
                    on ? 'border-amber-500/50 bg-amber-500/12 text-amber-500' : 'border-white/8 bg-sunken text-slate-500 hover:text-slate-300'
                  }`}
                >
                  {on ? <Check /> : s.icon} {s.label}
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </Modal>
  )
}
