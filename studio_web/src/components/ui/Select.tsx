// Desplegable con el tema oscuro y acento naranja: el campo con aspecto de input y un menú propio de vidrio (radio 12, borde naranja suave,
// opciones de 32px, seleccionada en naranja/16), en vez del menú del navegador, que no se puede estilizar.
// El menú va en un portal con posición fija, así que no lo recortan las tarjetas con overflow-hidden.
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'

export interface SelectOption {
  value: string
  label: string
  /** Texto gris a la derecha de la opción (p. ej. «hombre · es»). */
  hint?: string
  group?: string
  disabled?: boolean
}

export function Select({
  value,
  onChange,
  options,
  placeholder = 'Elegir…',
  size = 'md',
  className = '',
  ariaLabel,
  disabled,
}: {
  value: string
  onChange: (v: string) => void
  options: SelectOption[]
  placeholder?: string
  size?: 'sm' | 'md'
  className?: string
  ariaLabel?: string
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [hi, setHi] = useState(-1)
  const [pos, setPos] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const selected = options.find((o) => o.value === value)

  const place = useCallback(() => {
    const r = btn.current?.getBoundingClientRect()
    if (!r) return
    const menuH = Math.min(288, options.length * 32 + 16)
    const up = window.innerHeight - r.bottom < menuH + 12 && r.top > menuH + 12
    setPos({ left: r.left, width: r.width, top: up ? r.top - menuH - 4 : r.bottom + 4, up })
  }, [options.length])

  useLayoutEffect(() => {
    if (open) place()
  }, [open, place])

  useEffect(() => {
    if (!open) return
    setHi(Math.max(0, options.findIndex((o) => o.value === value)))
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (!btn.current?.contains(t) && !list.current?.contains(t)) setOpen(false)
    }
    const onScroll = (e: Event) => {
      if (list.current && e.target instanceof Node && list.current.contains(e.target)) return
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', place)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', place)
    }
  }, [open])

  const pick = (o: SelectOption) => {
    if (o.disabled) return
    onChange(o.value)
    setOpen(false)
    btn.current?.focus()
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (disabled) return
    if (!open && (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault()
      setOpen(true)
      return
    }
    if (!open) return
    if (e.key === 'Escape') {
      e.preventDefault()
      setOpen(false)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const step = e.key === 'ArrowDown' ? 1 : -1
      let i = hi
      for (let n = 0; n < options.length; n++) {
        i = (i + step + options.length) % options.length
        if (!options[i].disabled) break
      }
      setHi(i)
      list.current?.querySelector(`[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (options[hi]) pick(options[hi])
    } else if (e.key === 'Tab') {
      setOpen(false)
    }
  }

  const h = size === 'sm' ? 'h-8 text-xs' : 'h-10 text-[13px]'
  let lastGroup: string | undefined

  return (
    <>
      <button
        ref={btn}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onKey}
        className={`w-full ${h} pl-3.5 pr-2 bg-sunken border field inline-flex items-center gap-2 text-left cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
          open ? '!border-amber-500/50 shadow-[0_0_0_2px] shadow-amber-500/12' : ''
        } ${className}`}
      >
        <span className={`flex-1 min-w-0 truncate ${selected ? 'text-slate-100' : 'text-slate-500'}`}>{selected ? selected.label : placeholder}</span>
        {selected?.hint && <span className="hidden sm:inline shrink-0 max-w-[40%] truncate text-[11px] text-slate-500">{selected.hint}</span>}
        <ChevronDown className={`w-[18px] h-[18px] shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={list}
            role="listbox"
            onKeyDown={onKey}
            style={{ left: pos.left, top: pos.top, width: pos.width }}
            className="popover fixed z-[90] rounded-xl py-2 max-h-72 overflow-y-auto"
          >
            {options.length === 0 && <div className="px-4 py-1.5 text-xs text-slate-500">No hay opciones</div>}
            {options.map((o, i) => {
              const header = o.group && o.group !== lastGroup ? o.group : null
              lastGroup = o.group
              const on = o.value === value
              return (
                <React.Fragment key={`${o.group || ''}:${o.value}`}>
                  {header && <div className="px-4 pt-2 pb-1 text-[10px] font-bold uppercase tracking-[0.05em] text-slate-500">{header}</div>}
                  <div
                    data-i={i}
                    role="option"
                    aria-selected={on}
                    aria-disabled={o.disabled}
                    onMouseEnter={() => setHi(i)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(o)}
                    className={`min-h-8 px-4 py-1.5 flex items-center gap-2 text-[13px] ${
                      o.disabled ? 'text-slate-500/60 cursor-default' : 'cursor-pointer text-slate-100'
                    } ${on ? 'bg-amber-500/16' : i === hi && !o.disabled ? 'bg-white/8' : ''}`}
                  >
                    <span className="flex-1 min-w-0 truncate">{o.label}</span>
                    {o.hint && <span className="shrink-0 max-w-[45%] truncate text-[11px] text-slate-400">{o.hint}</span>}
                  </div>
                </React.Fragment>
              )
            })}
          </div>,
          document.body,
        )}
    </>
  )
}
