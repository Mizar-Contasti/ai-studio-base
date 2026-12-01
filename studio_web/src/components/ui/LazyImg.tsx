// Imagen que no mueve la página al cargar: ocupa el hueco de su contenedor (que fija el tamaño con aspect-* y relative),
// se carga en diferido (loading="lazy"), muestra un indicador mientras llega y aparece con un fundido (solo opacidad: nunca
// cambia de tamaño). Si falla, un aviso.
import React, { useEffect, useRef, useState } from 'react'
import { ImageOff, Loader2 } from 'lucide-react'

export function LazyImg({
  src,
  alt,
  fit = 'cover',
  imgClassName = '',
  onClick,
  eager,
}: {
  src: string
  alt: string
  fit?: 'cover' | 'contain'
  imgClassName?: string
  onClick?: () => void
  eager?: boolean
}) {
  const ref = useRef<HTMLImageElement>(null)
  const [state, setState] = useState<'loading' | 'ok' | 'error'>('loading')

  useEffect(() => {
    const img = ref.current
    setState(img && img.complete && img.naturalWidth > 0 ? 'ok' : 'loading')
  }, [src])

  return (
    <>
      {state !== 'ok' && (
        <span className="absolute inset-0 flex items-center justify-center bg-sunken/60 pointer-events-none" aria-hidden="true">
          {state === 'loading' ? <Loader2 className="w-5 h-5 animate-spin text-slate-500" /> : <ImageOff className="w-5 h-5 text-slate-500" />}
        </span>
      )}
      <img
        ref={ref}
        src={src}
        alt={alt}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        onLoad={() => setState('ok')}
        onError={() => setState('error')}
        onClick={onClick}
        className={`absolute inset-0 w-full h-full ${fit === 'contain' ? 'object-contain' : 'object-cover'} transition-opacity duration-300 ${
          state === 'ok' ? 'opacity-100' : 'opacity-0'
        } ${imgClassName}`}
      />
    </>
  )
}
