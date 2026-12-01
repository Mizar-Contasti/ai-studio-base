// Estudio › Personajes: un personaje puede tener imagen (Master y variantes) y voz (reparto). Aquí se juntan los dos.
// Las voces del proyecto que no son de ningún personaje salen abajo y se convierten en personaje con un clic.
// Al pulsar un personaje se abre su ficha con pestañas Imagen y Voz (editar abre página).
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, CheckCircle2, Copy, Image as ImageIcon, Loader2, Lock, Mic, Plus, UserPlus, Users } from 'lucide-react'
import { api, type CastCharacter, type CharacterItem, type MissingCharacterItem, type VoiceItem } from '../api'
import { PageActions, TabRow } from './ui/PageChrome'
import { Modal } from './ui/Modal'
import { Select } from './ui/Select'
import { EmptyState } from './ui/EmptyState'
import { Avatar, Field, btnGhost, btnOutline, btnPrimary, btnText, inputCls } from './ui/controls'
import { CharacterImagePanel } from './CharacterImagePanel'
import { CharacterVoicePanel } from './CharacterVoicePanel'
import { LazyImg } from './ui/LazyImg'

interface Props {
  projectId: string
  projects: { id: string; name: string }[]
  hasImage: boolean
  hasVoices: boolean
  characters: CharacterItem[]
  missingCharacters: MissingCharacterItem[]
  busyAction: string | null
  selected?: string
  onSelect: (slug?: string) => void
  onRegenerate: (slug: string, feedback: string) => Promise<void>
  onCreateMissing: (slug: string) => Promise<void>
  onRefreshCharacters: () => Promise<void>
  onNotify: (msg: string) => void
  onError: (err: unknown) => void
}

interface Persona {
  slug: string
  name: string
  image?: CharacterItem
  cast?: CastCharacter
}

const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
// «Serie · Personaje» → «Personaje»
const cleanName = (n: string) => n.replace(/^.*·\s*/, '')

export function PersonajesView(props: Props) {
  const { projectId, projects, hasImage, hasVoices, characters, missingCharacters, busyAction, selected, onSelect, onNotify, onError } = props
  const [cast, setCast] = useState<CastCharacter[]>([])
  const [voices, setVoices] = useState<VoiceItem[]>([])
  const [loading, setLoading] = useState(hasVoices)
  const [working, setWorking] = useState<string | null>(null)
  const [newOpen, setNewOpen] = useState(false)
  const [newName, setNewName] = useState('')
  const [newImage, setNewImage] = useState(hasImage)
  const [newVoice, setNewVoice] = useState(hasVoices)
  const [copyTarget, setCopyTarget] = useState<Record<string, string>>({})
  const [detailTab, setDetailTab] = useState<'imagen' | 'voz'>(hasImage ? 'imagen' : 'voz')

  const loadCast = useCallback(async () => {
    if (!hasVoices) return
    try {
      const c = await api.getCast(projectId)
      setCast(c.personajes)
      setVoices(c.voces)
    } catch (e) {
      onError(e)
    } finally {
      setLoading(false)
    }
  }, [projectId, hasVoices, onError])

  useEffect(() => {
    loadCast()
  }, [loadCast])

  const personas: Persona[] = useMemo(() => {
    const m = new Map<string, Persona>()
    if (hasImage) for (const ch of characters) m.set(ch.slug, { slug: ch.slug, name: ch.name, image: ch })
    for (const c of cast) {
      const p = m.get(c.slug)
      if (p) p.cast = c
      else m.set(c.slug, { slug: c.slug, name: c.nombre, cast: c })
    }
    return Array.from(m.values()).sort((a, b) => a.name.localeCompare(b.name, 'es'))
  }, [characters, cast, hasImage])

  const usedVoices = new Set(cast.map((c) => c.voz))
  const freeVoices = voices.filter((v) => !usedVoices.has(v.slug))
  const otherProjects = projects.filter((p) => p.id !== projectId)

  const run = async (key: string, fn: () => Promise<void>) => {
    setWorking(key)
    try {
      await fn()
    } catch (e) {
      onError(e)
    } finally {
      setWorking(null)
    }
  }

  const replaceCast = (c: CastCharacter) => setCast((cs) => (cs.some((x) => x.slug === c.slug) ? cs.map((x) => (x.slug === c.slug ? c : x)) : [...cs, c]))

  const createPersona = () =>
    run('new', async () => {
      const nombre = newName.trim()
      const slug = slugify(nombre)
      if (!slug) return
      if (newVoice && hasVoices) replaceCast((await api.putCastCharacter(projectId, slug, { nombre })).personaje)
      if (newImage && hasImage) {
        await props.onCreateMissing(slug)
      }
      setNewOpen(false)
      setNewName('')
      onNotify(`«${nombre}» creado${newImage && hasImage ? ': su imagen se está generando' : ''}`)
      onSelect(slug)
    })

  const voiceToPersona = (v: VoiceItem) =>
    run(`free:${v.slug}`, async () => {
      const r = await api.putCastCharacter(projectId, v.slug, { nombre: cleanName(v.nombre), voz: v.slug })
      replaceCast(r.personaje)
      onNotify(`«${r.personaje.nombre}» ya es un personaje con esa voz`)
    })

  const copyVoice = (v: VoiceItem) =>
    run(`copy:${v.slug}`, async () => {
      const destino = copyTarget[v.slug]
      if (!destino) return
      await api.copyVoice(projectId, v.slug, destino)
      setCopyTarget((t) => ({ ...t, [v.slug]: '' }))
      onNotify(`Voz «${v.nombre}» copiada a ${projects.find((p) => p.id === destino)?.name || destino}`)
    })

  // ---- Ficha de un personaje
  const current = selected ? personas.find((p) => p.slug === selected) : undefined
  if (selected) {
    if (!current && loading)
      return (
        <div className="p-12 text-center text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mx-auto" />
        </div>
      )
    const name = current?.name || selected
    const tabs = [
      ...(hasImage ? [{ key: 'imagen', label: 'Imagen', icon: <ImageIcon /> }] : []),
      ...(hasVoices ? [{ key: 'voz', label: 'Voz', icon: <Mic />, badge: current?.cast?.aprobada ? '✓' : undefined }] : []),
    ]
    const tab = tabs.some((t) => t.key === detailTab) ? detailTab : (tabs[0]?.key as 'imagen' | 'voz')
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <button className={btnGhost} onClick={() => onSelect(undefined)}>
            <ArrowLeft className="w-3.5 h-3.5" /> Personajes
          </button>
          {current?.image?.image_url ? (
            <img src={current.image.image_url} alt={name} className="w-9 h-9 rounded-full object-cover border border-white/12" />
          ) : (
            <Avatar name={name} size={36} />
          )}
          <h2 className="text-lg font-bold text-slate-100 truncate">{name}</h2>
        </div>
        <div className="border-b border-white/8">
          <TabRow tabs={tabs} active={tab} onChange={(k) => setDetailTab(k as 'imagen' | 'voz')} label={`Ficha de ${name}`} />
        </div>
        {tab === 'imagen' &&
          (current?.image ? (
            <CharacterImagePanel
              projectId={projectId}
              slug={selected}
              onRegenerate={props.onRegenerate}
              onRefreshCharacters={props.onRefreshCharacters}
              onDeleted={() => onSelect(undefined)}
              onNotify={onNotify}
              onError={onError}
              busyAction={busyAction}
            />
          ) : (
            <EmptyState
              icon={<ImageIcon />}
              title={`${name} aún no tiene imagen`}
              text="Se genera su imagen Master en el estilo del proyecto (unos 30 s de GPU)."
              action={
                <button className={btnOutline} disabled={!!busyAction} onClick={() => props.onCreateMissing(selected)}>
                  {busyAction === `create:${selected}` ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Crear su imagen
                </button>
              }
            />
          ))}
        {tab === 'voz' && (
          <CharacterVoicePanel
            projectId={projectId}
            slug={selected}
            name={name}
            cast={current?.cast || null}
            voices={voices}
            onCastChanged={replaceCast}
            onVoiceCreated={(v) => setVoices((vs) => [...vs.filter((x) => x.slug !== v.slug), v])}
            onNotify={onNotify}
            onError={onError}
          />
        )}
      </div>
    )
  }

  // ---- Lista de personajes
  return (
    <>
      <PageActions>
        <button className={btnPrimary} onClick={() => setNewOpen(true)}>
          <Plus className="w-4 h-4" /> Nuevo personaje
        </button>
      </PageActions>
      <Modal
        open={newOpen}
        onClose={() => setNewOpen(false)}
        shape="hero"
        icon={<UserPlus />}
        title="Nuevo personaje"
        description="Un personaje puede tener imagen y voz. Ponle el nombre tal como sale en el guion."
        chip="Personajes"
        footer={
          <>
            <button className={btnText} onClick={() => setNewOpen(false)}>
              Cancelar
            </button>
            <button className={btnPrimary} disabled={!!working || !newName.trim() || (!newImage && !newVoice)} onClick={createPersona}>
              {working === 'new' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />} Crear personaje
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <Field label="Nombre" required hint="Ej: Narrador, Abuela, Robot">
            <input
              autoFocus
              className={inputCls}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newName.trim()) createPersona()
              }}
            />
          </Field>
          <div className="flex flex-wrap gap-4 text-xs text-slate-300">
            {hasImage && (
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input type="checkbox" className="accent-amber-500" checked={newImage} onChange={(e) => setNewImage(e.target.checked)} /> Crear su imagen (unos 30 s de GPU)
              </label>
            )}
            {hasVoices && (
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input type="checkbox" className="accent-amber-500" checked={newVoice} onChange={(e) => setNewVoice(e.target.checked)} /> Darle voz
              </label>
            )}
          </div>
        </div>
      </Modal>

      <div className="space-y-6">
        {loading ? (
          // Mientras llega el reparto, tarjetas vacías del mismo tamaño que las de verdad: nada se mueve al cargar
          hasImage ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4" aria-busy="true" aria-label="Cargando personajes">
              {Array.from({ length: Math.max(5, Math.min(characters.length, 15)) }, (_, i) => (
                <div key={i} className="card overflow-hidden">
                  <div className="aspect-square bg-sunken animate-pulse" />
                  <div className="p-3 space-y-1.5">
                    <div className="h-5 w-2/3 rounded bg-white/6" />
                    <div className="h-5 w-1/2 rounded bg-white/4" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3" aria-busy="true" aria-label="Cargando personajes">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="card p-3.5 flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-white/6 animate-pulse shrink-0" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-4 w-2/3 rounded bg-white/6" />
                    <div className="h-3 w-1/2 rounded bg-white/4" />
                  </div>
                </div>
              ))}
            </div>
          )
        ) : personas.length === 0 ? (
          <EmptyState
            icon={<Users />}
            title="Este proyecto aún no tiene personajes"
            text="Crea uno y dale imagen, voz o las dos. Las voces sueltas del proyecto también se pueden convertir en personaje."
            action={
              <button className={btnOutline} onClick={() => setNewOpen(true)}>
                <Plus className="w-4 h-4" /> Crear el primer personaje
              </button>
            }
          />
        ) : !hasImage ? (
          // Proyecto sin imágenes: tarjetas compactas (avatar, nombre y voz)
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-3">
            {personas.map((p) => (
              <button key={p.slug} onClick={() => onSelect(p.slug)} data-tone={p.cast?.aprobada ? 'ok' : undefined} className="card card-hover p-3.5 flex items-center gap-3 text-left cursor-pointer">
                <Avatar name={p.name} size={40} />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-bold text-slate-100 truncate">{p.name}</div>
                  <div className="text-[11px] text-slate-400 truncate inline-flex items-center gap-1">
                    {p.cast?.aprobada ? <CheckCircle2 className="w-3 h-3 text-emerald-400" /> : <Mic className="w-3 h-3" />}
                    {p.cast?.voz_existe ? p.cast.voz_nombre.replace(/^.*·\s*/, '') : 'Sin voz'}
                    {p.cast && !p.cast.aprobada && p.cast.voz_existe ? ' · sin aprobar' : ''}
                  </div>
                </div>
              </button>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
            {personas.map((p) => (
              <button
                key={p.slug}
                onClick={() => onSelect(p.slug)}
                data-active={Boolean(p.image?.is_style_anchor)}
                className="card card-hover overflow-hidden flex flex-col text-left cursor-pointer group"
              >
                <div className="aspect-square bg-sunken overflow-hidden relative w-full">
                  {p.image?.image_url ? (
                    <LazyImg src={p.image.image_url} alt={p.name} />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center">
                      <Avatar name={p.name} size={64} />
                    </div>
                  )}
                  {p.image?.is_style_anchor && (
                    <span className="absolute top-2 left-2 px-2 py-0.5 rounded-md bg-amber-500/90 text-slate-950 text-[10px] font-bold inline-flex items-center gap-1 shadow">
                      <Lock className="w-2.5 h-2.5" /> Referencia
                    </span>
                  )}
                </div>
                <div className="p-3 space-y-1.5 w-full">
                  <div className="text-sm font-bold text-slate-100 truncate">{p.name}</div>
                  <div className="flex flex-wrap gap-1">
                    {hasImage && (
                      <span className={`px-1.5 h-5 inline-flex items-center gap-1 rounded-full text-[10px] font-semibold ${p.image?.has_master ? 'border border-amber-500/60 text-amber-500' : 'border border-slate-600 text-slate-400'}`}>
                        <ImageIcon className="w-2.5 h-2.5" /> {p.image?.has_master ? 'Imagen' : 'Sin imagen'}
                      </span>
                    )}
                    {hasVoices && (
                      <span
                        className={`px-1.5 h-5 inline-flex items-center gap-1 rounded-full text-[10px] font-semibold ${
                          p.cast?.aprobada ? 'bg-emerald-500/15 text-emerald-300' : p.cast?.voz_existe ? 'border border-amber-500/60 text-amber-500' : 'border border-slate-600 text-slate-400'
                        }`}
                      >
                        {p.cast?.aprobada ? <CheckCircle2 className="w-2.5 h-2.5" /> : <Mic className="w-2.5 h-2.5" />} {p.cast?.voz_existe ? p.cast.voz_nombre.replace(/^.*·\s*/, '') : 'Sin voz'}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}

        {hasVoices && freeVoices.length > 0 && (
          <div className="space-y-3">
            <div>
              <h3 className="text-[13px] font-bold text-slate-100">Voces sin personaje ({freeVoices.length})</h3>
              <p className="text-xs text-slate-400">Voces de este proyecto que todavía no son de ningún personaje. Conviértelas en personaje o cópialas a otro proyecto.</p>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {freeVoices.map((v) => (
                <div key={v.slug} className="card p-4 space-y-2.5">
                  <div className="min-w-0">
                    <div className="text-sm font-bold text-slate-100 truncate">{v.nombre}</div>
                    <div className="text-[11px] text-slate-500 truncate">{[v.genero, v.idioma, `${v.duracion}s`, v.copiada_de ? `copiada de ${v.copiada_de}` : ''].filter(Boolean).join(' · ')}</div>
                  </div>
                  {v.audio_url && <audio controls preload="none" src={v.audio_url} className="w-full h-8" />}
                  <div className="flex flex-wrap gap-2">
                    <button className={btnOutline} disabled={!!working} onClick={() => voiceToPersona(v)}>
                      {working === `free:${v.slug}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />} Crear personaje
                    </button>
                    {otherProjects.length > 0 && (
                      <div className="flex gap-2 flex-1 min-w-[220px]">
                        <Select
                          size="sm"
                          ariaLabel={`Proyecto al que copiar «${v.nombre}»`}
                          placeholder="Copiar a otro proyecto…"
                          value={copyTarget[v.slug] || ''}
                          onChange={(t) => setCopyTarget({ ...copyTarget, [v.slug]: t })}
                          options={otherProjects.map((p) => ({ value: p.id, label: p.name }))}
                        />
                        <button className={btnGhost} disabled={!!working || !copyTarget[v.slug]} onClick={() => copyVoice(v)}>
                          {working === `copy:${v.slug}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Copy className="w-3.5 h-3.5" />} Copiar
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {hasImage && missingCharacters.length > 0 && (
          <div className="space-y-3">
            <div>
              <h3 className="text-[13px] font-bold text-slate-100">Faltan por crear ({missingCharacters.length})</h3>
              <p className="text-xs text-slate-400">Personajes de próximos episodios que aún no tienen imagen. También se crean solos al producir cada episodio.</p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-2.5">
              {missingCharacters.map((m) => (
                <div key={m.slug} className="rounded-xl border border-dashed border-amber-500/22 p-3 flex flex-col justify-between gap-2.5">
                  <div>
                    <div className="text-sm font-bold text-slate-100">{m.name}</div>
                    <div className="text-[11px] text-slate-500">
                      Desde EP {String(m.first_episode).padStart(3, '0')} · {m.episodes_count} episodios
                    </div>
                  </div>
                  <button className={btnOutline} disabled={!!busyAction} onClick={() => props.onCreateMissing(m.slug)}>
                    {busyAction === `create:${m.slug}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />} Crear imagen
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  )
}
