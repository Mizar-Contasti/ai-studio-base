import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AudioLines,
  Box,
  Captions,
  ChevronRight,
  Clapperboard,
  Cpu,
  FileText,
  Film,
  FlaskConical,
  Gauge,
  HardDrive,
  LayoutDashboard,
  Image as ImageIcon,
  KeyRound,
  LayoutGrid,
  Library,
  MessageSquareText,
  Loader2,
  LogOut,
  Menu,
  MessageSquare,
  Mic,
  Moon,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Subtitles,
  Terminal,
  Trash2,
  Users,
  X,
  Zap,
} from 'lucide-react'
import {
  api,
  getStoredToken,
  getStoredUser,
  setStoredToken,
  setStoredUser,
  type AuthConfig,
  type CharacterItem,
  type ChatMessage,
  type EpisodeDetail,
  type EpisodeSummary,
  type MissingCharacterItem,
  type StudioProject,
  type StudioUser,
  type Telemetry,
} from './api'
import { CatalogView } from './components/CatalogView'
import { EpisodeStudioView } from './components/EpisodeStudioView'
import { DirectorChatView } from './components/DirectorChatView'
import { ProjectSettingsView } from './components/ProjectSettingsView'
import { SubtitlesView } from './components/SubtitlesView'
import { CreateProjectModal } from './components/CreateProjectModal'
import { ProjectSelector } from './components/ProjectSelector'
import { PageChromeContext, PageTabs, TabRow } from './components/ui/PageChrome'
import { PromptTemplatesView } from './components/PromptTemplatesView'
import { LorasView } from './components/LorasView'
import { Avatar, iconBtn } from './components/ui/controls'
import { ModelBenchmarkView } from './components/ModelBenchmarkView'
import { PruebasView } from './components/PruebasView'
import { ModelosView } from './components/ModelosView'
import { PersonajesView } from './components/PersonajesView'
import { FrasesView } from './components/FrasesView'
import { BibliotecaView } from './components/BibliotecaView'
import { VideoDefinitionView } from './components/VideoDefinitionView'
import { DashboardView } from './components/DashboardView'
import { ModelingStudioView } from './components/ModelingStudioView'

type TabKey =
  | 'dashboard'
  | 'catalog'
  | 'studio'
  | 'personajes'
  | 'audio'
  | 'video'
  | 'subtitles'
  | 'modeling'
  | 'pruebas'
  | 'benchmark'
  | 'modelos'
  | 'chat'
  | 'settings'

// Estudio: las secciones del proyecto. La barra lateral elige la sección; arriba van solo las subpestañas de esa sección.
const ESTUDIO_TABS: TabKey[] = ['personajes', 'audio', 'video', 'subtitles', 'modeling']

const TAB_TITLES: Record<TabKey, string> = {
  dashboard: 'Panel',
  catalog: 'Catálogo de episodios',
  studio: 'Episodio',
  personajes: 'Personajes',
  audio: 'Audio',
  video: 'Video',
  subtitles: 'Subtítulos',
  modeling: 'Modelado 3D',
  pruebas: 'Pruebas',
  benchmark: 'Benchmark',
  modelos: 'Modelos',
  chat: 'Director IA',
  settings: 'Ajustes',
}

// La dirección guarda proyecto, vista y pestaña: #/<proyecto>/<vista>[/<pestaña, personaje o episodio>].
const SLUGS: Record<TabKey, string> = {
  dashboard: 'panel',
  catalog: 'catalogo',
  studio: 'episodio',
  personajes: 'personajes',
  audio: 'audio',
  video: 'video',
  subtitles: 'subtitulos',
  modeling: 'modelado',
  pruebas: 'pruebas',
  benchmark: 'benchmark',
  modelos: 'modelos',
  chat: 'director',
  settings: 'ajustes',
}
// Sección de la barra lateral de cada vista (el acordeón abre la de la vista actual)
const TAB_GROUP: Partial<Record<TabKey, string>> = {
  personajes: 'estudio',
  audio: 'estudio',
  video: 'estudio',
  subtitles: 'estudio',
  modeling: 'estudio',
  catalog: 'produccion',
  studio: 'produccion',
  pruebas: 'pruebas',
  benchmark: 'pruebas',
  modelos: 'pruebas',
}

const parseHash = (): { project?: string; tab?: TabKey; sub?: string } => {
  const parts = window.location.hash
    .replace(/^#\/?/, '')
    .split('/')
    .filter(Boolean)
    .map((p) => {
      try {
        return decodeURIComponent(p)
      } catch {
        return p
      }
    })
  const tab = (Object.keys(SLUGS) as TabKey[]).find((k) => SLUGS[k] === parts[1])
  const sub = tab ? parts[2] : undefined
  return { project: parts[0], tab, sub }
}
const routeHash = (project: string, tab: TabKey, sub?: string) =>
  `#/${encodeURIComponent(project)}/${SLUGS[tab]}${sub ? `/${encodeURIComponent(sub)}` : ''}`

export default function App() {
  const [authed, setAuthed] = useState<boolean>(!!getStoredToken())
  const [user, setUser] = useState<StudioUser | null>(() => getStoredUser())
  const [authCfg, setAuthCfg] = useState<AuthConfig | null>(null)
  const [pinInput, setPinInput] = useState('')
  const [authError, setAuthError] = useState('')
  const [authLoading, setAuthLoading] = useState(false)
  const googleBtnRef = useRef<HTMLDivElement>(null)

  const [initRoute] = useState(parseHash)
  const [tab, setTab] = useState<TabKey>(initRoute.tab || 'dashboard')
  const [sub, setSub] = useState<string | undefined>(initRoute.sub)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [sysDockOpen, setSysDockOpen] = useState(false)
  const [openGroup, setOpenGroup] = useState<string | null>(() => TAB_GROUP[initRoute.tab || 'dashboard'] ?? null)
  const [rail, setRail] = useState<boolean>(() => {
    try {
      return localStorage.getItem('studio.rail') === '1'
    } catch {
      return false
    }
  })
  const toggleRail = () =>
    setRail((v) => {
      try {
        localStorage.setItem('studio.rail', v ? '0' : '1')
      } catch {
        /* sin almacenamiento */
      }
      return !v
    })
  const [createOpen, setCreateOpen] = useState(false)
  // Huecos de la cabecera común donde cada vista pone sus pestañas, buscador y acciones (components/ui/PageChrome)
  const [actionsEl, setActionsEl] = useState<HTMLDivElement | null>(null)
  const [searchEl, setSearchEl] = useState<HTMLDivElement | null>(null)
  const [tabsEl, setTabsEl] = useState<HTMLDivElement | null>(null)
  const [hasTabs, setHasTabs] = useState(false)
  const chrome = useMemo(() => ({ actions: actionsEl, search: searchEl, tabs: tabsEl, setHasTabs }), [actionsEl, searchEl, tabsEl])
  const [projects, setProjects] = useState<StudioProject[]>([])
  const [activeProjectId, setActiveProjectId] = useState<string>(initRoute.project || '')
  const [domain, setDomain] = useState('')
  const [googleClientId, setGoogleClientId] = useState('')
  const [allowedEmails, setAllowedEmails] = useState<string[]>([])

  const [telemetry, setTelemetry] = useState<Telemetry | null>(null)
  const [episodes, setEpisodes] = useState<EpisodeSummary[]>([])
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [statusFilter, setStatusFilter] = useState('ALL')
  const [search, setSearch] = useState('')

  const [selectedEpNum, setSelectedEpNum] = useState<number | null>(
    initRoute.tab === 'studio' && Number(initRoute.sub) > 0 ? Number(initRoute.sub) : null,
  )
  const [episodeDetail, setEpisodeDetail] = useState<EpisodeDetail | null>(null)
  const [epLoading, setEpLoading] = useState(false)

  const [characters, setCharacters] = useState<CharacterItem[]>([])
  const [missingCharacters, setMissingCharacters] = useState<MissingCharacterItem[]>([])
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([])
  const [chatSending, setChatSending] = useState(false)

  const [busyAction, setBusyAction] = useState<string | null>(null)
  const [consoleOpen, setConsoleOpen] = useState(false)
  const [chatDock, setChatDock] = useState(false)
  const [toast, setToast] = useState<{ msg: string; kind: 'ok' | 'err' } | null>(null)

  const notify = useCallback((msg: string, kind: 'ok' | 'err' = 'ok') => {
    setToast({ msg, kind })
    setTimeout(() => setToast(null), 4500)
  }, [])

  const handleErr = useCallback(
    (e: unknown) => {
      const m = e instanceof Error ? e.message : String(e)
      if (m === 'UNAUTHORIZED') {
        setAuthed(false)
        return
      }
      notify(m, 'err')
    },
    [notify],
  )

  const loadProjects = useCallback(async () => {
    try {
      const res = await api.listProjects()
      setProjects(res.projects)
      setDomain(res.domain || '')
      setGoogleClientId(res.google_client_id || '')
      setAllowedEmails(res.allowed_emails || [])
      if (res.projects.length && !res.projects.some((p) => p.id === activeProjectId)) {
        setActiveProjectId(res.projects[0].id)
      }
    } catch (e) {
      handleErr(e)
    }
  }, [activeProjectId, handleErr])

  const loadTelemetry = useCallback(async () => {
    try {
      const t = await api.telemetry()
      setTelemetry(t)
    } catch (e) {
      handleErr(e)
    }
  }, [handleErr])

  const loadEpisodes = useCallback(async () => {
    if (!activeProjectId) return
    try {
      const res = await api.listEpisodes(activeProjectId, statusFilter, search)
      setEpisodes(res.episodes)
      setCounts(res.counts)
    } catch (e) {
      handleErr(e)
    }
  }, [activeProjectId, statusFilter, search, handleErr])

  const loadEpisodeDetail = useCallback(
    async (epNum: number) => {
      if (!activeProjectId) return
      setEpLoading(true)
      try {
        const d = await api.getEpisode(activeProjectId, epNum)
        setEpisodeDetail(d)
      } catch (e) {
        handleErr(e)
      } finally {
        setEpLoading(false)
      }
    },
    [activeProjectId, handleErr],
  )

  const loadCharacters = useCallback(async () => {
    if (!activeProjectId) return
    try {
      const res = await api.listCharacters(activeProjectId)
      setCharacters(res.characters)
      setMissingCharacters(res.missing_characters || [])
    } catch (e) {
      handleErr(e)
    }
  }, [activeProjectId, handleErr])

  const loadChat = useCallback(async () => {
    try {
      const res = await api.getChat()
      setChatMessages(res.messages)
    } catch (e) {
      handleErr(e)
    }
  }, [handleErr])

  useEffect(() => {
    api.authConfig().then(setAuthCfg).catch(() => {})
  }, [authed])

  useEffect(() => {
    if (authed || !authCfg?.google_enabled || !authCfg.google_client_id) return
    const initGis = () => {
      const g = (window as unknown as {
        google?: { accounts?: { id?: { initialize: (o: unknown) => void; renderButton: (el: HTMLElement, o: unknown) => void } } }
      }).google
      if (!g?.accounts?.id || !googleBtnRef.current) return
      g.accounts.id.initialize({
        client_id: authCfg.google_client_id,
        callback: async (response: { credential?: string }) => {
          if (!response.credential) return
          setAuthError('')
          setAuthLoading(true)
          try {
            const res = await api.authGoogle(response.credential)
            setStoredToken(res.token)
            setStoredUser(res.user)
            setUser(res.user)
            setAuthed(true)
          } catch (e) {
            setAuthError(e instanceof Error ? e.message : 'Acceso denegado con esta cuenta de Google')
          } finally {
            setAuthLoading(false)
          }
        },
      })
      googleBtnRef.current.innerHTML = ''
      g.accounts.id.renderButton(googleBtnRef.current, {
        theme: 'filled_black',
        size: 'large',
        shape: 'pill',
        width: 320,
        text: 'continue_with',
        locale: 'es',
      })
    }

    const existing = document.getElementById('google-gis-script')
    if (existing) {
      initGis()
      return
    }
    const s = document.createElement('script')
    s.id = 'google-gis-script'
    s.src = 'https://accounts.google.com/gsi/client'
    s.async = true
    s.defer = true
    s.onload = initGis
    document.head.appendChild(s)
  }, [authed, authCfg])

  useEffect(() => {
    if (!authed) return
    loadProjects()
    loadTelemetry()
    loadChat()
  }, [authed, loadProjects, loadTelemetry, loadChat])

  useEffect(() => {
    if (!authed) return
    loadEpisodes()
    loadCharacters()
  }, [authed, activeProjectId, statusFilter, search, loadEpisodes, loadCharacters])

  useEffect(() => {
    if (!authed) return
    const id = setInterval(() => {
      loadTelemetry()
      if (tab === 'catalog') loadEpisodes()
      if (tab === 'studio' && selectedEpNum) loadEpisodeDetail(selectedEpNum)
    }, 4000)
    return () => clearInterval(id)
  }, [authed, tab, selectedEpNum, loadTelemetry, loadEpisodes, loadEpisodeDetail])

  // Dirección: cada cambio de proyecto, vista o pestaña se apunta en la URL; atrás/adelante del navegador la siguen.
  useEffect(() => {
    if (!authed || !activeProjectId) return
    const h = routeHash(activeProjectId, tab, sub)
    if (window.location.hash === h) return
    if (window.location.hash) window.history.pushState(null, '', h)
    else window.history.replaceState(null, '', h)
  }, [authed, activeProjectId, tab, sub])

  useEffect(() => {
    const onPop = () => {
      const r = parseHash()
      if (r.project) setActiveProjectId(r.project)
      if (r.tab) setTab(r.tab)
      setSub(r.sub)
      if (r.tab === 'studio' && Number(r.sub) > 0) {
        setSelectedEpNum(Number(r.sub))
        loadEpisodeDetail(Number(r.sub))
      }
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [loadEpisodeDetail])

  // Acordeón: se abre la sección de la vista actual. Y al cambiar de sección o de proyecto, la página vuelve arriba.
  useEffect(() => {
    const g = TAB_GROUP[tab]
    if (g) setOpenGroup(g)
    window.scrollTo(0, 0)
  }, [tab, activeProjectId])

  // Si se entra directo a un episodio (#/proyecto/episodio/N), se carga
  useEffect(() => {
    if (authed && tab === 'studio' && selectedEpNum && !episodeDetail && !epLoading) loadEpisodeDetail(selectedEpNum)
  }, [authed, tab, selectedEpNum])

  const doLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    setAuthError('')
    setAuthLoading(true)
    try {
      const res = await api.auth(pinInput)
      setStoredToken(res.token)
      setAuthed(true)
      setPinInput('')
    } catch {
      setAuthError('PIN o clave incorrectos')
    } finally {
      setAuthLoading(false)
    }
  }

  const activeProject = projects.find((p) => p.id === activeProjectId) || projects[0]
  const projMods = activeProject?.modulos
  const hasVideo = !projMods || Boolean(projMods.video)
  const hasImage = !projMods || Boolean(projMods.image)
  const hasModeling = Boolean(projMods?.modeling)
  const hasVoices = !projMods || Boolean(projMods.tts)
  const hasSubtitles = !projMods || Boolean(projMods.subtitles)

  const pickLandingTab = (p?: StudioProject): TabKey => {
    const m = p?.modulos
    if (!m || m.video) return 'catalog'
    if (m.image || m.tts) return 'personajes'
    if (m.modeling) return 'modeling'
    return 'settings'
  }

  // Al cambiar a un proyecto que no tiene la pestaña abierta, se adapta automáticamente
  useEffect(() => {
    if (tab === 'dashboard' || tab === 'chat' || tab === 'settings') return
    const falta =
      (!hasVideo && (tab === 'catalog' || tab === 'studio' || tab === 'video')) ||
      (!hasImage && !hasVoices && tab === 'personajes') ||
      (!hasVoices && tab === 'audio') ||
      (!hasModeling && tab === 'modeling') ||
      (!hasSubtitles && tab === 'subtitles') ||
      (!hasImage && tab === 'benchmark') ||
      (!hasImage && !hasVoices && !hasVideo && tab === 'pruebas')
    if (falta) {
      setTab(pickLandingTab(activeProject))
      setSub(undefined)
    }
  }, [hasVideo, hasImage, hasModeling, hasVoices, hasSubtitles, tab, activeProject])

  const switchTab = (key: TabKey, subTab?: string) => {
    setTab(key)
    setSub(subTab)
    setMobileNavOpen(false)
    if (key === 'studio' && selectedEpNum) loadEpisodeDetail(selectedEpNum)
    if (key === 'personajes') loadCharacters()
    if (key === 'chat') loadChat()
  }

  const openEpisode = (epNum: number) => {
    setSelectedEpNum(epNum)
    setTab('studio')
    setSub(String(epNum))
    setMobileNavOpen(false)
    loadEpisodeDetail(epNum)
  }

  const triggerProduce = async (epNum: number) => {
    setBusyAction(`produce:${epNum}`)
    try {
      await api.episodeAction(activeProjectId, epNum, 'produce')
      notify(`Producción iniciada para Episodio #${String(epNum).padStart(3, '0')}`)
      loadTelemetry()
      loadEpisodes()
      if (tab === 'studio' && selectedEpNum === epNum) loadEpisodeDetail(epNum)
    } catch (e) {
      handleErr(e)
    } finally {
      setBusyAction(null)
    }
  }

  const handleEpisodeAction = async (
    action: 'produce' | 'approve' | 'revise_scene' | 'retry_scene' | 'discard' | 'generate_storyboard',
    extra?: { scene_num?: number; feedback?: string; scope?: 'videos' | 'images' | 'audio' | 'subs' | 'all' },
  ) => {
    if (!selectedEpNum) return
    setBusyAction(action)
    try {
      const res = await api.episodeAction(activeProjectId, selectedEpNum, action, extra)
      if (action === 'discard') {
        await Promise.all([loadEpisodeDetail(selectedEpNum), loadEpisodes(), loadTelemetry()])
        notify(`✅ Desechado verificado del EP #${selectedEpNum}: ${res.summary || extra?.scope || 'todo'}`)
      } else {
        if (action === 'approve') notify(res.message || `Episodio #${selectedEpNum} aprobado`)
        else if (action === 'revise_scene') notify(`Regenerando escena #${extra?.scene_num}`)
        else if (action === 'retry_scene') notify(`Rehaciendo escena #${extra?.scene_num} y continuando desde aquí...`)
        else if (action === 'generate_storyboard') notify(`Storyboard IA generado (${res.scenes_count ?? 12} escenas listas para revisar)`)
        else notify(`Producción iniciada para Episodio #${selectedEpNum}`)
        await Promise.all([loadEpisodeDetail(selectedEpNum), loadEpisodes(), loadTelemetry()])
      }
    } catch (e) {
      handleErr(e)
    } finally {
      setBusyAction(null)
    }
  }

  const toggleModule = async (k: keyof Telemetry['modules']) => {
    if (!telemetry) return
    try {
      const res = await api.setModules({ [k]: !telemetry.modules[k] })
      setTelemetry({ ...telemetry, modules: res.modules })
      notify(`Módulo ${k.toUpperCase()} ${res.modules[k] ? 'activado' : 'desactivado'}`)
    } catch (e) {
      handleErr(e)
    }
  }

  // LOGIN GATE
  if (!authed) {
    const googleReady = Boolean(authCfg?.google_enabled && authCfg.google_client_id)
    return (
      <div className="min-h-screen flex items-center justify-center p-4 bg-canvas">
        <div className="card w-full max-w-sm p-7 space-y-6">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center">
              <Clapperboard className="w-6 h-6 text-amber-400" />
            </div>
            <div>
              <h1 className="font-display font-bold text-xl text-white tracking-tight">AI Studio</h1>
              <p className="text-xs text-slate-400">Estudio de producción audiovisual local</p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl bg-canvas border border-white/8 text-xs text-slate-300">
            <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-400" />
            <span>{googleReady ? 'Acceso privado con cuenta de Google autorizada' : 'Acceso privado con PIN o clave de la API'}</span>
          </div>

          {googleReady ? (
            <div className="space-y-3">
              <div ref={googleBtnRef} className="flex justify-center min-h-[44px]" />
              {authLoading && (
                <div className="flex items-center justify-center gap-2 text-xs text-amber-300">
                  <Loader2 className="w-4 h-4 animate-spin" /> Verificando sesión...
                </div>
              )}
              {authError && (
                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
                  {authError}
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={doLogin} className="space-y-4">
              <div className="space-y-2">
                <label className="text-xs text-slate-400 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-amber-400" /> PIN o clave de la API
                </label>
                <input
                  type="password"
                  autoFocus
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value)}
                  placeholder="PIN o clave"
                  className="w-full bg-canvas border field px-4 py-3 text-sm text-slate-100 placeholder:text-slate-500"
                />
                <p className="text-[11px] text-slate-500">Acepta el PIN que fijó el administrador del estudio o la clave de la API del servidor (archivo .env).</p>
                {authError && <p className="text-xs text-rose-400">{authError}</p>}
              </div>

              <button
                type="submit"
                disabled={authLoading || !pinInput.trim()}
                className="w-full py-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-sm transition cursor-pointer disabled:opacity-50 inline-flex items-center justify-center gap-2"
              >
                {authLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                Entrar al estudio
              </button>
            </form>
          )}
        </div>
      </div>
    )
  }

  const gpu = telemetry?.gpu
  const job = telemetry?.job
  const mods = telemetry?.modules
  const vramGb = gpu ? gpu.vram_used_mb / 1024 : 0
  const vramTotGb = gpu ? Math.max(1, gpu.vram_total_mb / 1024) : 16
  const vramPct = Math.min(100, Math.round((vramGb / vramTotGb) * 100))

  type NavItem = { key: TabKey; label: string; icon: React.ReactNode; badge?: number }
  const NAV: Record<TabKey, NavItem> = {
    dashboard: { key: 'dashboard', label: 'Panel', icon: <LayoutDashboard className="w-4 h-4" /> },
    personajes: { key: 'personajes', label: 'Personajes', icon: <Users className="w-4 h-4" /> },
    audio: { key: 'audio', label: 'Audio', icon: <AudioLines className="w-4 h-4" /> },
    video: { key: 'video', label: 'Video', icon: <Film className="w-4 h-4" /> },
    subtitles: { key: 'subtitles', label: 'Subtítulos', icon: <Captions className="w-4 h-4" /> },
    modeling: { key: 'modeling', label: 'Modelado 3D', icon: <Box className="w-4 h-4" /> },
    catalog: { key: 'catalog', label: 'Catálogo', icon: <LayoutGrid className="w-4 h-4" />, badge: counts.EN_REVISION || undefined },
    studio: { key: 'studio', label: 'Episodio', icon: <Clapperboard className="w-4 h-4" /> },
    pruebas: { key: 'pruebas', label: 'Pruebas', icon: <FlaskConical className="w-4 h-4" /> },
    benchmark: { key: 'benchmark', label: 'Benchmark', icon: <Gauge className="w-4 h-4" /> },
    modelos: { key: 'modelos', label: 'Modelos', icon: <HardDrive className="w-4 h-4" /> },
    chat: { key: 'chat', label: 'Director IA', icon: <MessageSquare className="w-4 h-4" /> },
    settings: { key: 'settings', label: 'Ajustes', icon: <SlidersHorizontal className="w-4 h-4" /> },
  }
  // Pestañas de Estudio que tiene este proyecto (según sus secciones)
  const estudioTabs = ESTUDIO_TABS.filter(
    (k) =>
      (k === 'personajes' && (hasImage || hasVoices)) ||
      (k === 'audio' && hasVoices) ||
      (k === 'video' && hasVideo) ||
      (k === 'subtitles' && hasSubtitles) ||
      (k === 'modeling' && hasModeling),
  )
  // Secciones de la barra lateral (acordeón). Los ajustes van en el engranaje del selector de proyecto;
  // el Director IA, en el botón de chat flotante.
  const NAV_GROUPS: { id: string; label: string; items: NavItem[] }[] = [
    { id: 'estudio', label: 'Estudio', items: estudioTabs.map((k) => NAV[k]) },
    { id: 'produccion', label: 'Episodios', items: hasVideo ? [NAV.catalog, NAV.studio] : [] },
    {
      id: 'pruebas',
      label: 'Pruebas',
      items: [...(hasImage || hasVoices || hasVideo ? [NAV.pruebas] : []), ...(hasImage ? [NAV.benchmark] : []), NAV.modelos],
    },
  ].filter((g) => g.items.length > 0)

  const sendChat = async (msg: string) => {
    setChatSending(true)
    try {
      const res = await api.sendChat(msg, activeProjectId)
      setChatMessages(res.messages)
      loadTelemetry()
      loadEpisodes()
    } catch (e) {
      handleErr(e)
    } finally {
      setChatSending(false)
    }
  }

  const selectProject = (pid: string) => {
    setActiveProjectId(pid)
    if (tab === 'studio') switchTab('catalog')
  }
  const openProjectSettings = (pid: string) => {
    setActiveProjectId(pid)
    switchTab('settings')
  }

  const nightButton = (
    <div>
      <button
        onClick={async () => {
          if (!activeProject) return
          setBusyAction('batch')
          try {
            await api.batchProduce(activeProject.id, 0)
            notify('Modo Nocturno activado — produciendo pendientes en secuencia sin suspender la PC')
            loadTelemetry()
            loadEpisodes()
          } catch (e) {
            handleErr(e)
          } finally {
            setBusyAction(null)
          }
        }}
        disabled={Boolean(job?.running) || busyAction === 'batch'}
        className="w-full h-8 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs inline-flex items-center justify-center gap-1.5 transition cursor-pointer disabled:opacity-40"
        title="Empieza desde la primera pendiente hasta la última toda la noche"
      >
        {job?.running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Moon className="w-3.5 h-3.5" />}
        {job?.running ? 'Produciendo...' : 'Modo Nocturno'}
      </button>
    </div>
  )

  // Ítem de la barra: principal en mayúsculas (32px) o subítem (36px). Activo: fondo naranja suave, texto naranja en negrita.
  const renderNavItem = (item: NavItem, compact: boolean, top = false) => {
    const active = tab === item.key
    return (
      <button
        key={item.key}
        onClick={() => switchTab(item.key)}
        aria-current={active ? 'page' : undefined}
        title={compact ? item.label : undefined}
        className={`w-full flex items-center gap-2.5 rounded-[9px] transition cursor-pointer ${
          compact ? 'h-10 justify-center' : top ? 'h-8 px-2.5' : 'h-9 px-2.5'
        } ${
          active
            ? `${top ? 'bg-amber-500/15' : 'bg-amber-500/20'} text-amber-500 font-bold`
            : `${top ? 'text-slate-400 font-bold' : 'text-slate-100 font-medium'} hover:text-white hover:bg-white/[0.04]`
        } ${!compact && top ? 'text-[11px] uppercase tracking-[0.05em]' : 'text-[13px]'}`}
      >
        <span className={`shrink-0 ${active ? 'text-amber-500' : 'text-slate-400'}`}>{item.icon}</span>
        {!compact && <span className="flex-1 min-w-0 truncate text-left">{item.label}</span>}
        {!compact && item.badge !== undefined && (
          <span
            className={`px-1.5 py-0.5 rounded-md text-[10px] font-semibold tabular-nums normal-case tracking-normal ${
              active ? 'bg-amber-500 text-slate-950' : 'bg-white/8 text-slate-300'
            }`}
          >
            {item.badge}
          </span>
        )}
      </button>
    )
  }

  const renderGroup = (g: { id: string; label: string; items: NavItem[] }) => {
    const open = openGroup === g.id
    return (
      <div key={g.id}>
        <button
          onClick={() => setOpenGroup(open ? null : g.id)}
          aria-expanded={open}
          className={`w-full h-8 flex items-center gap-2.5 px-2.5 rounded-[9px] text-[11px] font-bold uppercase tracking-[0.05em] transition cursor-pointer ${
            open ? 'bg-slate-100/6 text-slate-300' : 'text-slate-400 hover:text-white hover:bg-white/[0.04]'
          }`}
        >
          <ChevronRight className={`w-4 h-4 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} />
          <span className="truncate">{g.label}</span>
        </button>
        {open && (
          <div className="ml-[18px] mt-0.5 mb-1 pl-1.5 border-l border-slate-800 space-y-0.5">
            {g.items.map((it) => renderNavItem(it, false))}
          </div>
        )}
      </div>
    )
  }

  const sidebar = (compact: boolean) => (
    <div className="glass flex flex-col h-full border-r border-amber-500/22 shadow-[4px_0_24px_rgba(0,0,0,0.35)] select-none">
      {/* Marca: al pulsarla se pliega o se abre la barra */}
      <div className={`pt-3.5 pb-2 flex items-center ${compact ? 'justify-center px-2' : 'justify-between gap-2 px-3'}`}>
        <button
          onClick={toggleRail}
          title={rail ? 'Abrir la barra lateral' : 'Plegar la barra lateral'}
          aria-label={rail ? 'Abrir la barra lateral' : 'Plegar la barra lateral'}
          className="flex items-center gap-2.5 min-w-0 p-1 rounded-lg hover:bg-white/[0.04] text-left cursor-pointer"
        >
          <span className="w-[30px] h-[30px] shrink-0 rounded-lg bg-amber-500 flex items-center justify-center">
            <Clapperboard className="w-4 h-4 text-slate-950" />
          </span>
          {!compact && (
            <span className="min-w-0 leading-tight">
              <span className="block text-[13px] font-bold text-slate-100 truncate">AI Studio</span>
              <span className="block text-[11px] text-slate-500 truncate">{domain || 'Estudio local'}</span>
            </span>
          )}
        </button>
        {!compact && (
          <button onClick={() => setMobileNavOpen(false)} className="lg:hidden p-1.5 text-slate-400 hover:text-white cursor-pointer" aria-label="Cerrar menú">
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Selector de proyecto con su engranaje de ajustes */}
      <div className={compact ? 'px-2 pb-2' : 'px-3 pb-3'}>
        <ProjectSelector
          projects={projects}
          activeProjectId={activeProjectId}
          compact={compact}
          onSelect={selectProject}
          onSettings={openProjectSettings}
          onCreate={() => setCreateOpen(true)}
        />
      </div>

      {/* Navegación */}
      <nav className="px-2 pb-3 flex-1 overflow-y-auto space-y-1" aria-label="Navegación principal">
        {renderNavItem(NAV.dashboard, compact, true)}
        {compact
          ? NAV_GROUPS.map((g) => (
              <div key={g.id} className="pt-1 mt-1 border-t border-white/6 space-y-0.5">
                {g.items.map((it) => renderNavItem(it, true))}
              </div>
            ))
          : NAV_GROUPS.map(renderGroup)}
      </nav>

      {/* GPU y módulos (plegable) */}
      <div className="border-t border-white/8">
        {sysDockOpen && !compact && (
          <div className="px-3 pt-2.5 pb-2 space-y-2 border-b border-white/8 bg-black/20">
            {hasVideo && nightButton}
            {gpu && (
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] text-slate-400 tabular-nums">
                  <span>VRAM {vramGb.toFixed(1)}/{vramTotGb.toFixed(0)} GB ({gpu.gpu_util_pct}%)</span>
                  <span>{gpu.temp_c}°C</span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                  <div className={`h-full rounded-full transition-all ${vramPct > 88 ? 'bg-amber-400' : 'bg-emerald-400'}`} style={{ width: `${vramPct}%` }} />
                </div>
                {telemetry?.auto_heal && (
                  <div className="flex items-center justify-between text-[10px] text-slate-500">
                    <span>
                      Auto: <strong className="text-slate-300">{telemetry.auto_heal.active_profile}</strong> ({telemetry.auto_heal.reserve_gb}G)
                    </span>
                    {telemetry.auto_heal.heals_count > 0 && <span className="text-amber-300">↻ {telemetry.auto_heal.heals_count}</span>}
                  </div>
                )}
              </div>
            )}

            {/* Full / Light + Disco */}
            <div className="flex items-center gap-1.5">
              <div className="flex items-center bg-panel border border-white/8 rounded-lg p-0.5 text-[10px] flex-1">
                <button
                  onClick={async () => {
                    try {
                      await api.setGpuMode('full')
                      notify('Full Mode activado')
                      setTimeout(loadTelemetry, 4000)
                    } catch (e) {
                      handleErr(e)
                    }
                  }}
                  disabled={job?.running}
                  className={`flex-1 inline-flex items-center justify-center gap-1 py-1 rounded-md font-semibold cursor-pointer disabled:opacity-40 ${
                    (telemetry?.gpu_mode || 'full') === 'full' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Zap className="w-2.5 h-2.5" /> Full
                </button>
                <button
                  onClick={async () => {
                    try {
                      await api.setGpuMode('light')
                      notify('Light Mode activado')
                      setTimeout(loadTelemetry, 4000)
                    } catch (e) {
                      handleErr(e)
                    }
                  }}
                  disabled={job?.running}
                  className={`flex-1 inline-flex items-center justify-center gap-1 py-1 rounded-md font-semibold cursor-pointer disabled:opacity-40 ${
                    telemetry?.gpu_mode === 'light' ? 'bg-sky-500 text-slate-950' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Moon className="w-2.5 h-2.5" /> Light
                </button>
              </div>
              {telemetry?.disk_e && telemetry.disk_e.total_gb > 0 && (
                <button
                  onClick={async () => {
                    try {
                      const r = await api.cleanupScratch()
                      notify(`Temporales limpios: ${r.removed} archivos (${r.freed_mb} MB)`)
                      loadTelemetry()
                    } catch (e) {
                      handleErr(e)
                    }
                  }}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-panel hover:bg-elevated border border-white/8 text-[10px] text-slate-300 tabular-nums cursor-pointer"
                  title="Limpiar temporales del disco"
                >
                  <HardDrive className="w-3 h-3 text-slate-400" /> {telemetry.disk_e.free_gb}G
                </button>
              )}
            </div>

            {/* Módulos del motor */}
            {mods && (
              <div className="grid grid-cols-2 gap-1">
                {[
                  { k: 'tts' as const, label: 'Voz', icon: <Mic className="w-3 h-3" /> },
                  { k: 'image' as const, label: 'Img', icon: <ImageIcon className="w-3 h-3" /> },
                  { k: 'video' as const, label: 'Wan 2.2', icon: <Film className="w-3 h-3" /> },
                  { k: 'subtitles' as const, label: 'Subs', icon: <Subtitles className="w-3 h-3" /> },
                ].map((m) => (
                  <button
                    key={m.k}
                    onClick={() => toggleModule(m.k)}
                    className={`flex items-center gap-1.5 px-2 py-1 rounded-md text-[10px] font-medium border cursor-pointer ${
                      mods[m.k] ? 'bg-emerald-500/12 border-emerald-500/30 text-emerald-300' : 'bg-panel border-white/8 text-slate-500'
                    }`}
                  >
                    {m.icon} {m.label}
                  </button>
                ))}
              </div>
            )}

          </div>
        )}

        {/* Pie con botones de icono: GPU, consola, liberar VRAM y salir */}
        <div className={`p-2 flex items-center gap-1.5 ${compact ? 'flex-col' : ''}`}>
          <button
            onClick={() => {
              if (compact) {
                setRail(false)
                setSysDockOpen(true)
              } else setSysDockOpen((v) => !v)
            }}
            aria-expanded={sysDockOpen}
            title="GPU, Modo Full/Light y módulos"
            className={
              compact
                ? `${iconBtn} relative`
                : `flex-1 min-w-0 h-8 flex items-center gap-1.5 px-2 rounded-lg border text-[11px] text-left transition cursor-pointer ${
                    sysDockOpen ? 'bg-amber-500/15 border-amber-500/40 text-amber-300' : 'bg-white/5 border-white/12 text-slate-300 hover:text-white'
                  }`
            }
          >
            <span className={`w-2 h-2 rounded-full shrink-0 ${gpu?.comfy_online ? 'bg-emerald-400' : 'bg-rose-500'} ${compact ? 'absolute top-1 right-1' : ''}`} />
            {compact ? (
              <Cpu className="w-4 h-4" />
            ) : (
              <span className="truncate tabular-nums font-medium">{gpu ? `${vramGb.toFixed(1)}/${vramTotGb.toFixed(0)}G · ${gpu.temp_c}°C` : 'GPU'}</span>
            )}
          </button>
          <button
            onClick={() => setConsoleOpen((v) => !v)}
            className={`${iconBtn} ${consoleOpen ? '!bg-amber-500/15 !border-amber-500/40 !text-amber-400' : ''}`}
            title="Consola en vivo"
            aria-label="Consola en vivo"
          >
            <Terminal className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={async () => {
              await api.freeVram()
              notify('VRAM liberada')
              loadTelemetry()
            }}
            className={`${iconBtn} hover:!text-amber-400`}
            title="Liberar VRAM"
            aria-label="Liberar VRAM"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => {
              setStoredToken('')
              setUser(null)
              setAuthed(false)
            }}
            className={iconBtn}
            title="Cerrar sesión"
            aria-label="Cerrar sesión"
          >
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  )

  const title =
    tab === 'studio' && episodeDetail ? `Episodio ${String(episodeDetail.numero).padStart(3, '0')} — ${episodeDetail.titulo}` : TAB_TITLES[tab]

  return (
    <div className="min-h-screen flex bg-canvas text-slate-100">
      {/* Franja teal de 3px arriba del todo */}
      <div className="fixed top-0 inset-x-0 h-[3px] bg-teal-500 z-[60] pointer-events-none" aria-hidden="true" />

      {/* Barra lateral de escritorio (plegable a 60px) */}
      <aside className={`hidden lg:block shrink-0 sticky top-0 h-screen z-40 transition-[width] ${rail ? 'w-[60px]' : 'w-52'}`}>{sidebar(rail)}</aside>

      {/* Barra lateral en el móvil */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 h-full">{sidebar(false)}</div>
          <div className="flex-1 bg-black/60 backdrop-blur-xs" onClick={() => setMobileNavOpen(false)} />
        </div>
      )}

      <PageChromeContext.Provider value={chrome}>
        <div className="flex-1 min-w-0 flex flex-col">
          {/* Cabecera común: título, buscador, acciones y la fila de pestañas */}
          <header className="glass sticky top-0 z-30 border-b border-amber-500/18 shadow-[0_4px_24px_rgba(0,0,0,0.3)]">
            <div className="h-16 px-4 lg:px-6 flex items-center gap-3">
              <button
                onClick={() => setMobileNavOpen(true)}
                className="lg:hidden w-8 h-8 shrink-0 inline-flex items-center justify-center rounded-lg bg-white/5 border border-white/12 text-slate-300 cursor-pointer"
                aria-label="Abrir menú"
              >
                <Menu className="w-4 h-4" />
              </button>
              <h1 className="min-w-0 max-w-[40%] truncate font-semibold text-[15px] text-slate-100">{title}</h1>
              <div ref={setSearchEl} className="hidden md:flex flex-1 min-w-0 justify-center" />
              <div className="flex-1 md:hidden" />
              <div ref={setActionsEl} className="flex items-center gap-2 shrink-0" />
              {job?.running && (
                <>
                  <span className="hidden xl:inline-flex items-center gap-1.5 px-2.5 h-7 rounded-full bg-amber-500/15 border border-amber-500/30 text-[11px] font-medium text-amber-300 max-w-[260px] truncate">
                    <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                    <span className="truncate">{job.detail || 'Produciendo...'}</span>
                  </span>
                  <button
                    onClick={async () => {
                      await api.stopJobs()
                      notify('Deteniendo producción actual...')
                      loadTelemetry()
                    }}
                    className="h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <Square className="w-3 h-3" /> Detener
                  </button>
                </>
              )}
              {user?.picture ? (
                <img
                  src={user.picture}
                  alt={user.name}
                  title={`${user.name}${user.email ? ` · ${user.email}` : ''}`}
                  className="w-7 h-7 rounded-full shrink-0"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <span title={user?.name || 'Sesión activa'}>
                  <Avatar name={user?.name || 'Usuario'} size={28} />
                </span>
              )}
            </div>
            <div className="px-4 lg:px-6">
              <div ref={setTabsEl} />
              {!hasTabs && <TabRow tabs={[{ key: tab, label: NAV[tab].label, icon: NAV[tab].icon }]} active={tab} />}
            </div>
          </header>

          {/* Producción en marcha (cuando estás en otra vista) */}
          {job?.running && tab !== 'studio' && (
            <div className="bg-amber-500/10 border-b border-amber-500/25 px-4 lg:px-6 py-2 flex items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-amber-200 min-w-0">
                <Activity className="w-4 h-4 text-amber-400 animate-pulse shrink-0" />
                <span className="font-medium truncate">
                  Episodio #{job.current_episode ?? '—'}: {job.detail}
                </span>
              </div>
              {job.current_episode && (
                <button onClick={() => openEpisode(job.current_episode!)} className="px-3 py-1 rounded-md bg-amber-500 text-slate-950 font-semibold shrink-0 cursor-pointer">
                  Abrir estudio
                </button>
              )}
            </div>
          )}

          <main className="flex-1 p-4 lg:p-6 w-full">
            {tab === 'dashboard' && (
              <DashboardView project={activeProject} onEditProject={openProjectSettings} />
            )}

            {tab === 'modeling' && activeProject && <ModelingStudioView project={activeProject} onNotify={notify} onError={handleErr} />}

            {tab === 'catalog' && activeProject && (
              <CatalogView
                project={activeProject}
                episodes={episodes}
                counts={counts}
                statusFilter={statusFilter}
                search={search}
                onStatusChange={setStatusFilter}
                onSearchChange={setSearch}
                onOpenEpisode={openEpisode}
                onProduceEpisode={triggerProduce}
                onUploadCatalog={async (f) => {
                  const r = await api.uploadCatalog(activeProject.id, f)
                  notify(`Catálogo cargado: ${r.imported} filas (total ${r.total})`)
                  await Promise.all([loadEpisodes(), loadProjects()])
                }}
                onBatchProduce={async () => {
                  setBusyAction('batch')
                  try {
                    await api.batchProduce(activeProject.id, 0)
                    notify('Modo Auto continuo activado — produciendo todos los episodios pendientes')
                    loadTelemetry()
                    loadEpisodes()
                  } catch (e) {
                    handleErr(e)
                  } finally {
                    setBusyAction(null)
                  }
                }}
                jobRunning={Boolean(job?.running)}
                busyAction={busyAction}
              />
            )}

            {tab === 'studio' && (
              <EpisodeStudioView
                episode={episodeDetail}
                loading={epLoading}
                onBack={() => switchTab('catalog')}
                onRefresh={() => selectedEpNum && loadEpisodeDetail(selectedEpNum)}
                onSwitchEpisode={openEpisode}
                onAction={handleEpisodeAction}
                onUpdateScene={async (sceneNum, payload) => {
                  if (!selectedEpNum) return
                  await api.updateScene(activeProjectId, selectedEpNum, sceneNum, payload)
                  notify(`Guion y prompts de escena #${sceneNum} guardados`)
                  await loadEpisodeDetail(selectedEpNum)
                }}
                busyAction={busyAction}
              />
            )}

            {tab === 'personajes' && activeProject && (
              <PageTabs
                label="Personajes"
                active={sub === 'plantillas' || (sub === 'loras' && hasImage) ? sub : 'personajes'}
                onChange={(k) => setSub(k === 'personajes' ? undefined : k)}
                tabs={[
                  { key: 'personajes', label: 'Personajes', icon: <Users /> },
                  { key: 'plantillas', label: 'Plantillas', icon: <FileText /> },
                  ...(hasImage ? [{ key: 'loras', label: 'LoRAs', icon: <Sparkles /> }] : []),
                ]}
              />
            )}
            {tab === 'personajes' && activeProject && sub === 'plantillas' && (
              <PromptTemplatesView key={`${activeProjectId}:personaje`} projectId={activeProjectId} kind="personaje" onNotify={notify} onError={handleErr} />
            )}
            {tab === 'personajes' && activeProject && sub === 'loras' && hasImage && (
              <LorasView key={activeProjectId} projectId={activeProjectId} onNotify={notify} onError={handleErr} />
            )}
            {tab === 'personajes' && activeProject && sub !== 'plantillas' && !(sub === 'loras' && hasImage) && (
              <PersonajesView
                key={activeProjectId}
                projectId={activeProjectId}
                projects={projects}
                hasImage={hasImage}
                hasVoices={hasVoices}
                characters={characters}
                missingCharacters={missingCharacters}
                busyAction={busyAction}
                selected={sub}
                onSelect={(slug) => setSub(slug)}
                onRefreshCharacters={async () => {
                  await Promise.all([loadCharacters(), loadEpisodes()])
                }}
                onNotify={notify}
                onError={handleErr}
                onCreateMissing={async (slug) => {
                  setBusyAction(`create:${slug}`)
                  try {
                    await api.ensureCharacter(activeProjectId, slug)
                    notify(`Imagen de «${slug}» creada`)
                    await loadCharacters()
                  } catch (e) {
                    handleErr(e)
                  } finally {
                    setBusyAction(null)
                  }
                }}
                onRegenerate={async (slug, fb) => {
                  setBusyAction(`char:${slug}`)
                  try {
                    await api.regenerateCharacter(activeProjectId, slug, fb)
                    notify(`Regenerando «${slug}»`)
                    await loadCharacters()
                  } catch (e) {
                    handleErr(e)
                  } finally {
                    setBusyAction(null)
                  }
                }}
              />
            )}

            {tab === 'audio' && activeProject && (
              <>
                <PageTabs
                  label="Audio"
                  active={sub === 'voces' ? 'voces' : sub === 'frases' || sub === 'plantillas' ? 'frases' : 'biblioteca'}
                  onChange={(k) => setSub(k === 'biblioteca' ? undefined : k)}
                  tabs={[
                    { key: 'biblioteca', label: 'Biblioteca', icon: <Library /> },
                    { key: 'voces', label: 'Plantillas de voz', icon: <Mic /> },
                    { key: 'frases', label: 'Frases', icon: <MessageSquareText /> },
                  ]}
                />
                {sub === 'voces' ? (
                  <PromptTemplatesView key={`${activeProjectId}-voz`} projectId={activeProjectId} kind="voz" onNotify={notify} onError={handleErr} />
                ) : sub === 'frases' || sub === 'plantillas' ? (
                  <FrasesView key={activeProjectId} projectId={activeProjectId} onNotify={notify} onError={handleErr} onOpenBiblioteca={() => setSub(undefined)} />
                ) : (
                  <BibliotecaView key={activeProjectId} projectId={activeProjectId} onNotify={notify} onError={handleErr} />
                )}
              </>
            )}

            {tab === 'video' && activeProject && (
              <PageTabs
                label="Video"
                active={sub === 'plantillas' ? 'plantillas' : 'definicion'}
                onChange={(k) => setSub(k === 'plantillas' ? 'plantillas' : undefined)}
                tabs={[
                  { key: 'definicion', label: 'Definición', icon: <Film /> },
                  { key: 'plantillas', label: 'Plantillas', icon: <FileText /> },
                ]}
              />
            )}
            {tab === 'video' && activeProject && sub === 'plantillas' && (
              <PromptTemplatesView key={`${activeProjectId}:video`} projectId={activeProjectId} kind="video" onNotify={notify} onError={handleErr} />
            )}
            {tab === 'video' && activeProject && sub !== 'plantillas' && (
              <VideoDefinitionView
                key={activeProject.id}
                project={activeProject}
                onSave={async (payload) => {
                  try {
                    await api.updateProject(activeProject.id, payload)
                    notify('Definición del video guardada')
                    await loadProjects()
                  } catch (e) {
                    handleErr(e)
                  }
                }}
              />
            )}

            {tab === 'subtitles' && activeProject && (
              <SubtitlesView key={activeProject.id} projectId={activeProject.id} tab={sub} onTabChange={(k) => setSub(k || undefined)} onNotify={notify} onError={handleErr} />
            )}

            {tab === 'pruebas' && activeProject && (
              <PruebasView
                key={activeProject.id}
                projectId={activeProject.id}
                tab={sub}
                onTabChange={(k) => setSub(k || undefined)}
                imagen={hasImage}
                voz={hasVoices}
                video={hasVideo}
                jobRunning={Boolean(job?.running)}
                onNotify={notify}
                onError={handleErr}
                onCharacterSaved={() => {
                  loadCharacters()
                  loadEpisodes()
                }}
              />
            )}

            {tab === 'modelos' && <ModelosView tab={sub} onTabChange={(k) => setSub(k || undefined)} onNotify={notify} onError={handleErr} />}

            {tab === 'benchmark' && (
              <ModelBenchmarkView
                projectId={activeProjectId}
                tab={sub}
                onTabChange={setSub}
                jobRunning={Boolean(job?.running)}
                onNotify={notify}
                onError={handleErr}
                onCharacterSaved={() => {
                  loadCharacters()
                  loadEpisodes()
                }}
              />
            )}

            {tab === 'chat' && <DirectorChatView messages={chatMessages} sending={chatSending} onSend={sendChat} />}

            {tab === 'settings' && activeProject && (
              <ProjectSettingsView
                key={activeProject.id}
                project={activeProject}
                tab={sub}
                onTabChange={setSub}
                onSave={async (payload) => {
                  try {
                    await api.updateProject(activeProject.id, payload)
                    notify('Ajustes del proyecto guardados')
                    await loadProjects()
                  } catch (e) {
                    handleErr(e)
                  }
                }}
                domain={domain}
                googleClientId={googleClientId}
                allowedEmails={allowedEmails}
                onSaveAccess={async (payload) => {
                  try {
                    await api.updateProject(activeProject.id, payload)
                    notify('Acceso al estudio guardado')
                    await loadProjects()
                  } catch (e) {
                    handleErr(e)
                  }
                }}
              />
            )}

          </main>
        </div>
      </PageChromeContext.Provider>

      {/* Director IA acoplado a la derecha: estrecha el contenido, no lo tapa */}
      {chatDock && tab !== 'chat' && (
        <aside className="fixed inset-0 z-50 lg:sticky lg:inset-auto lg:top-0 lg:z-auto lg:w-[360px] lg:h-screen lg:shrink-0 flex flex-col bg-panel border-l border-white/8">
          <button
            onClick={() => setChatDock(false)}
            title="Plegar el Director IA"
            className="h-16 shrink-0 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <MessageSquare className="w-4 h-4" /> Director IA
          </button>
          <div className="flex-1 min-h-0">
            <DirectorChatView compact messages={chatMessages} sending={chatSending} onSend={sendChat} />
          </div>
        </aside>
      )}
      {!chatDock && tab !== 'chat' && (
        <button
          onClick={() => {
            setChatDock(true)
            loadChat()
          }}
          title="Director IA"
          aria-label="Abrir el Director IA"
          className="fixed bottom-5 right-5 z-40 w-[60px] h-[60px] bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-[24px_24px_0_24px] shadow-[0_4px_12px_rgba(0,0,0,0.25)] inline-flex items-center justify-center cursor-pointer transition"
        >
          <MessageSquare className="w-7 h-7" />
        </button>
      )}

      <CreateProjectModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreate={async (payload) => {
          try {
            const r = await api.createProject({ ...payload })
            notify(`Proyecto «${r.project.name}» creado`)
            await loadProjects()
            setActiveProjectId(r.project.id)
            switchTab(pickLandingTab(r.project))
          } catch (e) {
            handleErr(e)
            throw e
          }
        }}
      />

      {/* Consola de actividad (plegable) */}
      {consoleOpen && (
        <div
          className={`fixed bottom-4 left-4 right-[92px] z-40 glass border border-amber-500/22 rounded-2xl shadow-2xl overflow-hidden ${rail ? 'lg:left-[76px]' : 'lg:left-56'} ${
            chatDock && tab !== 'chat' ? 'lg:right-[376px]' : ''
          }`}
        >
          <div className="px-4 py-2.5 border-b border-white/8 flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-2 font-semibold text-slate-200">
              <Terminal className="w-3.5 h-3.5 text-amber-400" /> Consola de actividad en vivo
            </span>
            <button onClick={() => setConsoleOpen(false)} className="text-slate-400 hover:text-white cursor-pointer" aria-label="Cerrar consola">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="max-h-48 overflow-y-auto p-3 font-mono text-[11px] text-slate-300 space-y-1">
            {telemetry?.logs && telemetry.logs.length > 0 ? (
              telemetry.logs.map((line, i) => (
                <div key={i} className="leading-relaxed">
                  {line}
                </div>
              ))
            ) : (
              <div className="text-slate-500">Sin eventos recientes en esta sesión.</div>
            )}
          </div>
        </div>
      )}

      {/* Aviso */}
      {toast && (
        <div
          className={`fixed bottom-5 right-[92px] z-[80] px-4 py-3 rounded-xl text-xs font-medium shadow-2xl border max-w-md ${
            toast.kind === 'ok' ? 'bg-[#10221b] border-emerald-500/40 text-emerald-200' : 'bg-[#261116] border-rose-500/40 text-rose-200'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  )
}
