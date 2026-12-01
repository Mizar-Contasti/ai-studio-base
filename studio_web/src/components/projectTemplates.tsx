// Plantillas de proyecto y secciones (módulos). Las usan el modal de crear proyecto, el Panel y los Ajustes.
import React from 'react'
import { Box, Captions, Film, Image as ImageIcon, Mic } from 'lucide-react'
import type { ProjectModules } from '../api'

export interface TemplateDef {
  id: string
  label: string
  desc: string
  icon: React.ReactNode
  modulos: ProjectModules
}

export const TEMPLATES: TemplateDef[] = [
  {
    id: 'video',
    label: 'Videos',
    desc: 'Catálogo de episodios, storyboard, personajes, voz, Wan 2.2 y subtítulos.',
    icon: <Film />,
    modulos: { video: true, image: true, tts: true, subtitles: true, modeling: false },
  },
  {
    id: 'image',
    label: 'Imágenes',
    desc: 'Personajes con sus variantes y prompts, y el Laboratorio de modelos.',
    icon: <ImageIcon />,
    modulos: { video: false, image: true, tts: false, subtitles: false, modeling: false },
  },
  {
    id: 'modeling',
    label: 'Modelado 3D',
    desc: 'Hojas de referencia frente / perfil / espalda y conceptos para 3D.',
    icon: <Box />,
    modulos: { video: false, image: true, tts: false, subtitles: false, modeling: true },
  },
  {
    id: 'voice',
    label: 'Voz',
    desc: 'Reparto con voces clonadas o diseñadas, lotes de frases y frases sueltas en MP3.',
    icon: <Mic />,
    modulos: { video: false, image: false, tts: true, subtitles: false, modeling: false },
  },
]

/** Secciones que puede tener un proyecto, en el orden de la barra lateral. */
export const SECTION_META: { key: keyof ProjectModules; label: string; desc: string; icon: React.ReactNode }[] = [
  { key: 'video', label: 'Video', desc: 'Catálogo de episodios y Estudio de producción.', icon: <Film /> },
  { key: 'image', label: 'Imagen', desc: 'Personajes y Laboratorio de modelos.', icon: <ImageIcon /> },
  { key: 'modeling', label: 'Modelado 3D', desc: 'Hojas de referencia para 3D.', icon: <Box /> },
  { key: 'tts', label: 'Audio', desc: 'Voces: reparto, frases y biblioteca del proyecto.', icon: <Mic /> },
  { key: 'subtitles', label: 'Subtítulos', desc: 'Subtítulos quemados en los videos.', icon: <Captions /> },
]

export const DEFAULT_MODULES: ProjectModules = { tts: true, image: true, video: true, subtitles: true, modeling: false }

/** «Video · Imagen · Audio»: las secciones activas de un proyecto, para subtítulos de listas. */
export const sectionsSummary = (m?: ProjectModules) =>
  SECTION_META.filter((s) => (m || DEFAULT_MODULES)[s.key])
    .map((s) => s.label)
    .join(' · ') || 'Sin secciones'
