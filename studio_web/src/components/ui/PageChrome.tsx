// Cabecera común de página: barra superior (título, buscador, acciones) y debajo SIEMPRE una fila de
// pestañas. La cabecera la pinta App; cada vista mete ahí sus pestañas, su buscador y sus acciones con estos componentes
// (portales a los huecos de la cabecera). Si una vista no pone pestañas, App muestra una sola con su nombre.
import React, { createContext, useContext, useEffect } from 'react'
import { createPortal } from 'react-dom'

export interface TabDef {
  key: string
  label: string
  icon?: React.ReactNode
  badge?: React.ReactNode
}

interface Slots {
  actions: HTMLElement | null
  search: HTMLElement | null
  tabs: HTMLElement | null
  setHasTabs: (v: boolean) => void
}

export const PageChromeContext = createContext<Slots>({ actions: null, search: null, tabs: null, setHasTabs: () => {} })

/** Botones de la derecha de la barra superior (acción principal al final). */
export function PageActions({ children }: { children: React.ReactNode }) {
  const { actions } = useContext(PageChromeContext)
  return actions ? createPortal(children, actions) : null
}

/** Buscador centrado de la barra superior (solo en las listas). */
export function PageSearch({ children }: { children: React.ReactNode }) {
  const { search } = useContext(PageChromeContext)
  return search ? createPortal(children, search) : null
}

/** Pestañas de la vista, en la fila de pestañas de la cabecera. */
export function PageTabs(props: { tabs: TabDef[]; active: string; onChange: (key: string) => void; label?: string }) {
  const { tabs, setHasTabs } = useContext(PageChromeContext)
  useEffect(() => {
    setHasTabs(true)
    return () => setHasTabs(false)
  }, [setHasTabs])
  return tabs ? createPortal(<TabRow {...props} />, tabs) : null
}

/** Fila de pestañas: icono, texto semibold, activa en naranja con indicador de 3px. */
export function TabRow({ tabs, active, onChange, label }: { tabs: TabDef[]; active: string; onChange?: (key: string) => void; label?: string }) {
  return (
    <div role="tablist" aria-label={label} className="flex items-end gap-1 overflow-x-auto">
      {tabs.map((t) => {
        const on = t.key === active
        return (
          <button
            key={t.key}
            role="tab"
            aria-selected={on}
            onClick={() => onChange?.(t.key)}
            className={`relative h-11 shrink-0 inline-flex items-center gap-2 px-3 rounded-t-md text-xs font-semibold transition cursor-pointer ${
              on ? 'text-amber-500' : 'text-slate-400 hover:text-white hover:bg-white/8'
            }`}
          >
            {t.icon && <span className="shrink-0 [&>svg]:w-[18px] [&>svg]:h-[18px]">{t.icon}</span>}
            {t.label}
            {t.badge !== undefined && t.badge !== null && (
              <span className={`px-1.5 rounded text-[10px] tabular-nums ${on ? 'bg-amber-500/15' : 'bg-white/5'}`}>{t.badge}</span>
            )}
            {on && <span className="absolute inset-x-1 bottom-0 h-[3px] rounded-full bg-amber-500" aria-hidden="true" />}
          </button>
        )
      })}
    </div>
  )
}
