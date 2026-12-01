// Panel del proyecto activo: sus datos en tarjetas. Las secciones del proyecto se encienden
// en el engranaje (Ajustes › General) y los proyectos se cambian o se crean en el selector de proyecto.
import React from 'react'
import { Box, CheckCircle2, Clock, Eye, Film, Mic, Pencil, Users } from 'lucide-react'
import type { StudioProject } from '../api'
import { btnOutline } from './ui/controls'
import { DEFAULT_MODULES } from './projectTemplates'

/** Tarjeta de dato: cuadro de icono naranja, etiqueta gris y número naranja. */
function StatCard({ icon, label, value }: { icon: React.ReactNode; label: string; value: number }) {
  return (
    <div className="card p-3.5 flex items-center gap-3">
      <div className="w-10 h-10 shrink-0 rounded-lg bg-amber-500/8 text-amber-500 flex items-center justify-center [&>svg]:w-5 [&>svg]:h-5">{icon}</div>
      <div className="min-w-0 leading-tight">
        <div className="text-[11px] font-semibold text-slate-400 truncate">{label}</div>
        <div className="text-xl font-bold text-amber-500 tabular-nums">{value}</div>
      </div>
    </div>
  )
}

export function DashboardView({ project, onEditProject }: { project?: StudioProject; onEditProject: (projectId: string) => void }) {
  if (!project) return null
  const m = { ...DEFAULT_MODULES, ...(project.modulos || {}) }
  const s = project.stats || { total: 0, hechas: 0, en_revision: 0, pendientes: 0 }
  const stats: { key: string; icon: React.ReactNode; label: string; value: number }[] = []
  if (m.video) {
    stats.push({ key: 'total', icon: <Film />, label: 'Episodios', value: s.total ?? 0 })
    stats.push({ key: 'rev', icon: <Eye />, label: 'En revisión', value: s.en_revision ?? 0 })
    stats.push({ key: 'hechas', icon: <CheckCircle2 />, label: 'Completados', value: s.hechas ?? 0 })
    stats.push({ key: 'pend', icon: <Clock />, label: 'Pendientes', value: s.pendientes ?? 0 })
  }
  if (m.image) stats.push({ key: 'chars', icon: <Users />, label: 'Personajes', value: s.characters ?? 0 })
  if (m.tts) stats.push({ key: 'voices', icon: <Mic />, label: 'Audios de voz', value: s.voices ?? 0 })
  if (m.modeling) stats.push({ key: 'model', icon: <Box />, label: 'Modelado', value: s.modeling ?? 0 })

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-bold text-slate-100">Estadísticas de {project.name}</h2>
          {project.tagline && <p className="text-xs text-slate-400">{project.tagline}</p>}
        </div>
        <button className={btnOutline} onClick={() => onEditProject(project.id)}>
          <Pencil className="w-3.5 h-3.5" /> Ajustes del proyecto
        </button>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {stats.map((st) => (
          <StatCard key={st.key} icon={st.icon} label={st.label} value={st.value} />
        ))}
      </div>
    </div>
  )
}
