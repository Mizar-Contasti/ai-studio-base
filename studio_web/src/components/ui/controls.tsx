// Controles del tema oscuro con acento naranja. Clases de botón, campo con etiqueta en el borde,
// interruptor y avatar de iniciales.
import React from 'react'

const btnBase =
  'inline-flex items-center justify-center gap-1.5 h-8 px-3.5 rounded-lg text-xs font-semibold whitespace-nowrap transition cursor-pointer disabled:cursor-not-allowed'
/** Acción principal: naranja sólido; deshabilitado, blanco/12. */
export const btnPrimary = `${btnBase} bg-amber-500 hover:bg-amber-400 text-slate-950 disabled:bg-white/12 disabled:text-white/30`
/** Secundaria destacada: contorno naranja. */
export const btnOutline = `${btnBase} border border-amber-500/50 text-amber-500 hover:bg-amber-500/10 disabled:opacity-40`
/** Secundaria discreta. */
export const btnGhost = `${btnBase} bg-white/5 hover:bg-white/10 border border-white/14 text-slate-200 disabled:opacity-40`
/** Sin fondo (Cancelar, «Agregar…»). */
export const btnText = `${btnBase} px-2.5 text-slate-300 hover:text-white hover:bg-white/8 disabled:opacity-40`
/** Peligro: contorno y texto naranja-rojo. */
export const btnDanger = `${btnBase} border border-orange-500/50 text-orange-500 hover:bg-orange-500/10 disabled:opacity-40`
/** Botón cuadrado de icono de 32px. */
export const iconBtn =
  'w-8 h-8 shrink-0 inline-flex items-center justify-center rounded-lg border bg-white/5 border-white/12 text-slate-400 hover:text-white transition cursor-pointer disabled:opacity-40'

/** Entrada de texto de un Field. */
export const inputCls = 'w-full h-10 px-3.5 bg-sunken border field text-[13px] text-slate-100 placeholder:text-slate-500'
/** Área de texto de un Field. */
export const areaCls = 'w-full px-3.5 py-2.5 bg-sunken border field text-[13px] text-slate-100 placeholder:text-slate-500 resize-y'
/** Select nativo de un Field. */
export const selectCls = `${inputCls} pr-8 cursor-pointer`

/** Campo con la etiqueta montada en el borde (estilo «outlined») y ayuda gris debajo. */
export function Field({
  label,
  hint,
  required,
  className = '',
  children,
}: {
  label: string
  hint?: React.ReactNode
  required?: boolean
  className?: string
  children: React.ReactNode
}) {
  return (
    <label className={`relative block ${className}`}>
      <span className="absolute -top-[7px] left-3 z-10 px-1 rounded bg-panel text-[10.5px] leading-[14px] font-medium text-slate-400 pointer-events-none">
        {label}
        {required && ' *'}
      </span>
      {children}
      {hint && <span className="block mt-1 pl-3.5 text-[10.5px] text-slate-400">{hint}</span>}
    </label>
  )
}

/** Interruptor (pista de 34×14, botón de 20px). */
export function Switch({ checked, onChange, disabled, label }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="relative w-[38px] h-6 shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
    >
      <span className={`absolute left-0.5 right-0.5 top-[5px] h-3.5 rounded-full transition ${checked ? 'bg-amber-500/50' : 'bg-white/30'}`} />
      <span
        className={`absolute top-0.5 w-5 h-5 rounded-full shadow transition-all ${checked ? 'left-[17px] bg-amber-500' : 'left-0 bg-[#e0e0e0]'}`}
      />
    </button>
  )
}

/** Fila de ajuste: título, descripción gris con sangría y el interruptor a la derecha. */
export function SwitchRow({
  title,
  description,
  icon,
  checked,
  onChange,
  disabled,
}: {
  title: string
  description?: string
  icon?: React.ReactNode
  checked: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <div className="flex items-start justify-between gap-4 py-3 border-b border-white/6 last:border-0">
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-[13px] font-medium text-slate-100">
          {icon && <span className="text-amber-500 [&>svg]:w-4 [&>svg]:h-4">{icon}</span>}
          {title}
        </div>
        {description && <div className="pl-6 mt-0.5 text-[11px] text-slate-400">{description}</div>}
      </div>
      <Switch checked={checked} onChange={onChange} disabled={disabled} label={title} />
    </div>
  )
}

export const initials = (name: string) =>
  (name || '?')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join('')
    .toUpperCase()

/** Avatar redondo de iniciales: el activo en naranja con texto oscuro. */
export function Avatar({ name, active, size = 26 }: { name: string; active?: boolean; size?: number }) {
  return (
    <span
      style={{ width: size, height: size }}
      className={`shrink-0 rounded-full inline-flex items-center justify-center text-[10px] font-bold ${
        active ? 'bg-amber-500 text-slate-950' : 'bg-white/8 text-slate-200'
      }`}
    >
      {initials(name)}
    </span>
  )
}
