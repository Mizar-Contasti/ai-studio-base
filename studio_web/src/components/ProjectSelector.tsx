// Selector de proyecto: botón con el nombre y, al lado, el engranaje de ajustes.
// El menú lleva «Crear un proyecto nuevo» y la lista de proyectos, cada uno con su lápiz de ajustes.
import React, { useEffect, useRef, useState } from 'react'
import { ChevronDown, Pencil, Plus, Settings } from 'lucide-react'
import type { StudioProject } from '../api'
import { Avatar, iconBtn } from './ui/controls'
import { sectionsSummary } from './projectTemplates'

export function ProjectSelector({
  projects,
  activeProjectId,
  compact,
  onSelect,
  onSettings,
  onCreate,
}: {
  projects: StudioProject[]
  activeProjectId: string
  /** Barra lateral plegada: solo el avatar, y el menú se abre a la derecha. */
  compact?: boolean
  onSelect: (projectId: string) => void
  onSettings: (projectId: string) => void
  onCreate: () => void
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const active = projects.find((p) => p.id === activeProjectId) || projects[0]

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const pick = (fn: () => void) => () => {
    setOpen(false)
    fn()
  }

  return (
    <div ref={box} className="relative">
      {compact ? (
        <button
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={open}
          title={`Proyecto: ${active?.name || ''}`}
          className="w-9 h-9 mx-auto rounded-lg inline-flex items-center justify-center hover:bg-white/8 cursor-pointer"
        >
          <Avatar name={active?.name || '?'} active size={28} />
        </button>
      ) : (
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setOpen((v) => !v)}
            aria-haspopup="menu"
            aria-expanded={open}
            className="flex-1 min-w-0 h-[34px] px-2.5 rounded-lg border border-slate-800 hover:border-amber-500/40 inline-flex items-center gap-2 text-left cursor-pointer transition"
          >
            <span className="flex-1 min-w-0 truncate text-xs font-semibold text-slate-100">{active?.name || 'Proyecto'}</span>
            <ChevronDown className={`w-3.5 h-3.5 shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
          <button
            onClick={() => active && onSettings(active.id)}
            className={iconBtn}
            title="Ajustes del proyecto"
            aria-label="Ajustes del proyecto"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      )}

      {open && (
        <div
          role="menu"
          className={`popover absolute z-50 w-72 p-1 rounded-3xl ${compact ? 'left-full top-0 ml-2' : 'left-0 top-full mt-1.5'}`}
        >
          <button
            role="menuitem"
            onClick={pick(onCreate)}
            className="w-full h-8 px-4 rounded-[18px] inline-flex items-center gap-2 text-xs font-semibold text-amber-500 hover:bg-white/8 cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Crear un proyecto nuevo
          </button>
          <div className="my-1 border-t border-white/8" />
          <div className="max-h-80 overflow-y-auto">
            {projects.map((p) => {
              const on = p.id === active?.id
              return (
                <div
                  key={p.id}
                  role="menuitemradio"
                  aria-checked={on}
                  tabIndex={0}
                  onClick={pick(() => onSelect(p.id))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') pick(() => onSelect(p.id))()
                  }}
                  className={`h-[46px] px-3 rounded-[18px] flex items-center gap-2.5 cursor-pointer ${on ? 'bg-amber-500/16' : 'hover:bg-white/8'}`}
                >
                  <Avatar name={p.name} active={on} />
                  <div className="flex-1 min-w-0 leading-tight">
                    <div className={`text-xs truncate ${on ? 'font-bold text-slate-100' : 'font-medium text-slate-200'}`}>{p.name}</div>
                    <div className="text-[11px] text-slate-400 truncate">{sectionsSummary(p.modulos)}</div>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      setOpen(false)
                      onSettings(p.id)
                    }}
                    title="Ajustes del proyecto"
                    aria-label={`Ajustes de ${p.name}`}
                    className="w-7 h-7 shrink-0 rounded-full inline-flex items-center justify-center text-slate-400 hover:text-amber-500 hover:bg-white/8 cursor-pointer"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
