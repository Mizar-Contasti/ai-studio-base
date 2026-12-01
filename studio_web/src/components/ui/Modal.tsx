// Modales del tema oscuro. Fondo negro/55 con desenfoque; papel de vidrio con borde naranja suave y sombra con brillo.
//   sheet: ajustes pequeños (600px, radio 12, título sin X).
//   wide:  formulario ancho, como «Crear un proyecto nuevo» (1200px, radio 24, sin X).
//   hero:  alta rápida (600px, radio 36, cabecera naranja con círculo, chip y X).
// Escape y un clic fuera lo cierran.
import React, { useEffect } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

export function Modal({
  open,
  onClose,
  shape = 'sheet',
  title,
  description,
  icon,
  chip,
  footer,
  children,
}: {
  open: boolean
  onClose: () => void
  shape?: 'sheet' | 'wide' | 'hero'
  title: string
  description?: string
  icon?: React.ReactNode
  chip?: string
  footer?: React.ReactNode
  children: React.ReactNode
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null
  const width = shape === 'wide' ? 'max-w-[1200px]' : 'max-w-[600px]'

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4 sm:p-8 bg-black/55 backdrop-blur-[6px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={title} data-shape={shape} className={`modal w-full ${width} max-h-[calc(100vh-4rem)] flex flex-col overflow-hidden`}>
        {shape === 'hero' ? (
          <div className="relative px-6 pt-5 pb-4 text-center bg-amber-500/10 border-b border-slate-800 flex flex-col items-center gap-1.5">
            {icon && (
              <div className="w-[52px] h-[52px] rounded-full bg-gradient-to-b from-amber-400 to-amber-500 text-slate-950 shadow-lg shadow-amber-500/40 flex items-center justify-center [&>svg]:w-7 [&>svg]:h-7">
                {icon}
              </div>
            )}
            <h2 className="mt-1 text-sm font-bold text-slate-100">{title}</h2>
            {description && <p className="text-xs text-slate-400 max-w-[360px]">{description}</p>}
            {chip && (
              <span className="mt-0.5 px-2 h-5 inline-flex items-center rounded-full border border-amber-500/70 text-amber-500 text-[10px] font-semibold">
                {chip}
              </span>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar"
              className="absolute top-3 right-3 w-7 h-7 rounded-full text-slate-400 hover:text-white hover:bg-white/8 inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <div className="px-6 pt-4 pb-3">
            <h2 className="text-sm font-semibold text-slate-100">{title}</h2>
            {description && <p className="text-xs text-slate-400 mt-0.5">{description}</p>}
          </div>
        )}
        <div className={`px-6 pt-4 pb-5 overflow-y-auto ${shape === 'hero' ? '' : 'border-t border-slate-800'}`}>{children}</div>
        {footer && (
          <div className={`px-6 py-3.5 flex flex-wrap items-center justify-end gap-2 border-t border-slate-800 ${shape === 'hero' ? 'bg-panel/50' : ''}`}>
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
