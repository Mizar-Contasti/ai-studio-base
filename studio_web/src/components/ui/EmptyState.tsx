// Estados vacíos.
//   rich:   caja con icono de 48px, título, texto y botón con contorno («＋ Crear la primera…»).
//   simple: tarjeta de borde discontinuo con el texto gris centrado.
import React from 'react'

export function EmptyState({
  icon,
  title,
  text,
  action,
  variant = 'rich',
}: {
  icon?: React.ReactNode
  title?: string
  text?: React.ReactNode
  action?: React.ReactNode
  variant?: 'rich' | 'simple'
}) {
  if (variant === 'simple')
    return <div className="rounded-xl border border-dashed border-amber-500/22 p-6 text-center text-xs text-slate-400">{text}</div>
  return (
    <div className="card rounded-[30px] px-6 py-10 flex flex-col items-center text-center gap-2">
      {icon && <div className="text-slate-400 [&>svg]:w-12 [&>svg]:h-12">{icon}</div>}
      {title && <div className="mt-1 text-sm font-semibold text-slate-200">{title}</div>}
      {text && <div className="max-w-md text-xs text-slate-400">{text}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}
