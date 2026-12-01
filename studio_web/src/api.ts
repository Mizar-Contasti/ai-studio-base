export interface ProjectModules {
  tts: boolean
  image: boolean
  video: boolean
  subtitles: boolean
  modeling?: boolean
}

export interface StudioProject {
  id: string
  name: string
  tagline: string
  local_dir: string
  episodes_dir: string
  characters_dir: string
  catalog_path: string
  /** Slug de la voz de narración, de la biblioteca de voces del propio proyecto ('' = sin elegir). */
  voice: string
  aspect: string
  style_prompt: string
  created_at: string
  /** Qué produce el proyecto. Sin definir: todo. */
  modulos?: ProjectModules
  stats?: {
    total: number
    hechas: number
    en_revision: number
    pendientes: number
    voices?: number
    modeling?: number
    characters?: number
  }
}

export interface ModelingAsset {
  filename: string
  title: string
  prompt: string
  view_preset: string
  created_at: string
  size_kb: number
  image_url: string | null
}

export interface EpisodeDiskStats {
  exists: boolean
  ep_dir?: string
  audios: number
  laminas: number
  clips: number
  scenes_total: number
  has_master_video: boolean
  has_master_audio: boolean
  has_title_card: boolean
  has_mosaic: boolean
}

export interface EpisodeSummary {
  numero: number
  titulo: string
  estado: 'PENDIENTE' | 'EN_PROGRESO' | 'EN_REVISION' | 'HECHA'
  personajes_texto: string
  personajes_requeridos: string[]
  personajes_faltantes: string[]
  /** Línea final opcional del episodio. */
  nota: string
  disk: EpisodeDiskStats
}

export interface SceneDetail {
  index: number
  narration: string
  characters: string[]
  is_dialogue: boolean
  image_prompt: string
  video_prompt: string
  duration_s: number | null
  has_lamina: boolean
  has_clip: boolean
  has_audio: boolean
  lamina_url: string | null
  clip_url: string | null
  audio_url: string | null
}

export interface SubtitleCue {
  start: string
  end: string
  text: string
}

export interface EpisodeDetail {
  numero: number
  titulo: string
  estado: string
  /** Guion completo del episodio. */
  guion: string
  /** Línea final opcional del episodio. */
  nota: string
  personajes_requeridos: string[]
  master_video_url: string | null
  master_audio_url: string | null
  title_card_url: string | null
  qa_mosaic_url: string | null
  subtitles_ass_url: string | null
  subtitles: SubtitleCue[]
  video_is_animated: boolean
  scenes: SceneDetail[]
  disk: EpisodeDiskStats
  job: Telemetry['job']
}

export interface CharacterItem {
  slug: string
  name: string
  has_master: boolean
  image_url: string | null
  episodes_count: number
  variants_count?: number
  is_style_anchor?: boolean
}

export interface CharacterImageItem {
  filename: string
  is_master: boolean
  image_url: string | null
  prompt: string
  has_recorded_prompt: boolean
  source: string
  created_at: string
  size_kb: number
}

export interface CharacterDetail {
  slug: string
  name: string
  category: string
  is_style_anchor: boolean
  default_prompt: string
  images: CharacterImageItem[]
}

export interface MissingCharacterItem {
  slug: string
  name: string
  first_episode: number
  episodes_count: number
}

export interface ChatMessage {
  role: 'user' | 'assistant'
  text: string
}

export interface BenchmarkModel {
  id: string
  name: string
  engine: string
  filename: string
  size_gb: number
  supports_ref: boolean
  is_turbo?: boolean
  notes: string
}

export interface BenchmarkPreset {
  id: string
  label: string
  category: string
  prompt: string
}

export interface BenchmarkResultItem {
  model_id: string | null
  model_name: string
  engine: string
  ok: boolean
  /** Segundos de generación; null en las pruebas reconstruidas solo por sus imágenes. */
  gen_sec: number | null
  seed?: number
  used_anchor?: boolean
  path?: string
  image_url?: string | null
  error?: string
}

/** en_curso: corriendo ahora · terminada · interrumpida: el servidor se reinició a mitad. */
export type BenchmarkEstado = 'en_curso' | 'terminada' | 'interrumpida'
/** null: prueba nueva · anterior: de history.json · reconstruida: solo por sus imágenes (sin prompt ni tiempos). */
export type BenchmarkOrigen = 'anterior' | 'reconstruida' | null

/** Una prueba del Benchmark (o de Pruebas > Imagen), con sus resultados. */
export interface BenchmarkRun {
  id: string
  created_at: string
  finished_at: string | null
  estado: BenchmarkEstado
  origen: BenchmarkOrigen
  prompt: string
  negative_prompt: string
  seed: number | null
  use_style_anchor: boolean | null
  width: number | null
  height: number | null
  project_id: string | null
  project_name: string | null
  seccion?: BenchmarkSeccion
  models: { id: string | null; name: string; engine: string | null }[]
  results: BenchmarkResultItem[]
  /** Modelo que se está probando ahora (solo en_curso). */
  actual: string | null
  error: string | null
  total_sec: number | null
}

/** Fila del historial. */
export interface BenchmarkSummary {
  id: string
  created_at: string
  finished_at: string | null
  estado: BenchmarkEstado
  origen: BenchmarkOrigen
  prompt: string
  project_id: string | null
  project_name: string | null
  seed: number | null
  use_style_anchor: boolean | null
  total_sec: number | null
  seccion?: BenchmarkSeccion
  /** Primera imagen de la prueba (para las miniaturas de Pruebas > Imagen). */
  portada_url?: string | null
  models: string[]
  n_total: number
  n_ok: number
}

export type BenchmarkSeccion = 'benchmark' | 'pruebas'

export interface BenchmarkPage {
  pruebas: BenchmarkSummary[]
  total: number
  page: number
  per_page: number
  pages: number
  /** id de la prueba que está corriendo, si hay una. */
  en_curso: string | null
}

export interface Telemetry {
  gpu: {
    gpu_name: string
    vram_used_mb: number
    vram_total_mb: number
    vram_pct: number
    gpu_util_pct: number
    temp_c: number
    power_w: number
    ram_used_gb: number
    ram_total_gb: number
    ram_pct: number
    comfy_online: boolean
    comfy_queue_running: number
    comfy_queue_pending: number
  }
  gpu_mode?: 'full' | 'light'
  disk_e?: {
    free_gb: number
    total_gb: number
    used_pct: number
  }
  auto_heal?: {
    enabled: boolean
    active_profile: string
    reserve_gb: number
    lowvram: boolean
    heals_count: number
    last_heal_at: string | null
    last_heal_reason: string
    ram_pct: number
    baseline_vram_gb: number
  }
  logs?: string[]
  job: {
    running: boolean
    mode: string
    current_episode: number | null
    stage: string
    detail: string
    last_episode_done: number | null
    started_at: string | null
    awaiting_review_ep?: number | null
    last_error?: string
    progress_pct?: number
  }
  modules: {
    tts: boolean
    image: boolean
    video: boolean
    subtitles: boolean
  }
}

export interface AuthConfig {
  google_enabled: boolean
  google_client_id: string
  pin_enabled: boolean
  domain: string
}

export interface StudioUser {
  email: string
  name: string
  picture: string
}

const TOKEN_STORAGE_KEY = 'ai_studio_token'
const USER_STORAGE_KEY = 'ai_studio_user'

export function getStoredToken(): string {
  return localStorage.getItem(TOKEN_STORAGE_KEY) || ''
}

export function setStoredToken(token: string) {
  if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token)
  else {
    localStorage.removeItem(TOKEN_STORAGE_KEY)
    localStorage.removeItem(USER_STORAGE_KEY)
  }
}

export function getStoredUser(): StudioUser | null {
  try {
    const raw = localStorage.getItem(USER_STORAGE_KEY)
    return raw ? (JSON.parse(raw) as StudioUser) : null
  } catch {
    return null
  }
}

export function setStoredUser(user: StudioUser | null) {
  if (user) localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(user))
  else localStorage.removeItem(USER_STORAGE_KEY)
}

async function req<T>(url: string, opts: RequestInit = {}): Promise<T> {
  const token = getStoredToken()
  const headers: Record<string, string> = {
    ...(opts.headers as Record<string, string> | undefined),
  }
  if (token) headers['X-API-Key'] = token
  if (opts.body && !(opts.body instanceof FormData) && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json'
  }
  const res = await fetch(url, { ...opts, headers })
  if (res.status === 401) {
    setStoredToken('')
    throw new Error('UNAUTHORIZED')
  }
  if (!res.ok) {
    let detail = `Error ${res.status}`
    try {
      const j = await res.json()
      const d = j?.detail ?? j?.message
      if (typeof d === 'string') detail = d
      else if (Array.isArray(d)) detail = d.map((x: { msg?: string }) => x?.msg || JSON.stringify(x)).join('; ')
      else if (d) detail = JSON.stringify(d)
    } catch {
      /* ignore */
    }
    throw new Error(detail)
  }
  return res.json() as Promise<T>
}

export interface VoiceItem {
  slug: string
  nombre: string
  genero: string
  notas: string
  idioma: string
  origen: string
  creada: string
  ref_txt: string
  duracion: number
  editable: boolean
  instruccion: string
  copiada_de?: string
  audio_url: string | null
}

export interface SubtitleStyle {
  fuente: string
  tamano: number
  color: string
  contorno: string
  grosor: number
  sombra: number
  negrita: boolean
  margen: number
  max_caracteres: number
  max_lineas: number
}

export interface CastSample {
  url: string | null
  texto: string
}

export interface CastCharacterInput {
  nombre: string
  descripcion: string
  voz: string
  velocidad: number
  tono: number
  muestra_es: string
  muestra_en: string
  alias: string[]
}

export interface CastCharacter {
  slug: string
  nombre: string
  descripcion: string
  alias: string[]
  voz: string
  voz_nombre: string
  voz_existe: boolean
  velocidad: number
  tono: number
  aprobada: boolean
  muestras: { es: CastSample; en: CastSample }
  actualizado: string
}

export interface LineFile {
  personaje: string
  texto: string
  duracion: number
  kb: number
  creado: string
  url: string | null
}

export interface VoiceClip {
  archivo: string
  titulo: string
  texto: string
  idioma: 'es' | 'en'
  personaje: string
  personaje_slug: string
  voz: string
  voz_nombre: string
  velocidad: number
  tono: number
  duracion: number
  kb: number
  gen_sec: number
  creado: string
  url: string | null
  /** id de la frase plantilla de la que sale */
  frase?: string
}

export interface Phrase {
  id: string
  titulo: string
  texto: string
  idioma: 'es' | 'en'
  creada: string
  actualizada: string
}

export interface PromptTemplate {
  id: string
  titulo: string
  prompt: string
  negativo: string
  notas: string
  creada: string
  actualizada: string
  /** Plantilla del sistema (del motor o del catálogo): no se cambia, se duplica al proyecto */
  sistema?: boolean
  /** voz: idioma de la toma, lo que dice, género y categoría (Acentos, Criaturas…) */
  idioma?: 'es' | 'en'
  texto?: string
  genero?: string
  categoria?: string
  /** subtitulos: el estilo completo */
  estilo?: SubtitleStyle
}
export type TemplateKind = 'personaje' | 'video' | 'voz' | 'subtitulos'
export interface PromptTemplateInput {
  titulo: string
  prompt?: string
  negativo?: string
  notas?: string
  idioma?: 'es' | 'en'
  texto?: string
  genero?: string
  categoria?: string
  estilo?: SubtitleStyle
}

export interface ClipInput {
  texto: string
  idioma: 'es' | 'en'
  personaje?: string
  voz?: string
  velocidad?: number
  tono?: number
  titulo?: string
  frase?: string
  /** Pruebas > Voz: se guarda aparte, no en la Biblioteca de Audio */
  prueba?: boolean
}

// ---- Pruebas y Modelos (studio_pruebas.py)
export type ModeloTipo = 'imagen' | 'video' | 'voz' | 'lora' | 'componente'
export interface ModeloInstalado {
  id: string
  nombre: string
  archivo: string
  carpeta: string
  carpeta_titulo: string
  tipo: ModeloTipo
  gb: number | null
  modificado: string
  uso: string
  proyecto?: string
}
export interface ModeloCarpeta {
  id: string
  titulo: string
  detalle: string
  ruta: string
}
export interface ModelosInstalados {
  tipos: { tipo: ModeloTipo; titulo: string; modelos: ModeloInstalado[] }[]
  carpetas: ModeloCarpeta[]
  raiz: string
  disco_libre_gb: number | null
  /** Si hay clave de Hugging Face / Civitai en el .env del servidor (nunca se ve la clave) */
  claves: { huggingface: boolean; civitai: boolean }
}
export interface ModeloRevision {
  fuente: 'huggingface' | 'civitai' | 'local'
  titulo: string
  pagina: string | null
  licencia: string | null
  base: string | null
  protegido: boolean
  tipo_civitai?: string
  archivos: { archivo: string; bytes: number | null; gb: number | null; carpeta_sugerida: string; existe?: boolean; principal?: boolean }[]
}
export interface ModeloDescarga {
  id: string
  fuente: 'huggingface' | 'civitai' | 'local'
  titulo: string
  pagina: string | null
  licencia: string | null
  archivo: string
  nombre: string
  carpeta: string
  destino: string
  bytes: number
  bytes_total: number | null
  mb_s: number | null
  estado: 'en_curso' | 'terminada' | 'error' | 'cancelada' | 'interrumpida'
  fase: string | null
  error: string | null
  creado: string
  terminado: string | null
  verificado: 'sha256' | 'cabecera' | null
}
export interface VideoPrueba {
  id: string
  creado: string
  terminado: string | null
  estado: 'en_curso' | 'terminada' | 'error' | 'interrumpida'
  fase: string | null
  modelo: string
  prompt: string
  negativo: string
  duracion: number
  segundos: string
  fuente: string
  archivo: string
  imagen: string
  video: string | null
  gen_sec: number | null
  semilla: number | null
  mb?: number
  error: string | null
  video_url: string | null
  imagen_url: string | null
}

export interface LinesStatus {
  job: {
    running?: boolean
    total?: number
    hechas?: number
    saltadas?: number
    fallidas?: { id: string; idioma: string; error: string }[]
    actual?: string
    inicio?: string
    fin?: string
    sin_voz?: Record<string, number>
  }
  dir: string
  archivos: Record<string, Record<string, LineFile>>
}

// ---- LoRAs por proyecto (studio_lora.py): entrenar con ai-toolkit y probar en ComfyUI
export interface LoraAjustes {
  pasos: number
  resolucion: number[]
  rango: number
  lr: number
  guardar_cada: number
  muestras: boolean
  descarga_capas: number
}

export type LoraEstado = 'nuevo' | 'entrenando' | 'listo' | 'parado' | 'error' | 'interrumpido'

export interface LoraEntrenamiento {
  version: number
  inicio: string
  fin: string
  segundos: number
  pasos: number
  pasos_hechos: number
  resolucion: number[]
  vram_base_mb: number
  vram_pico_mb: number
  perdida: number | null
  resultado: 'listo' | 'parado' | 'error'
  error: string
}

export interface LoraCheckpoint {
  archivo: string
  paso: number
  mb: number
}

export interface LoraItem {
  nombre: string
  trigger: string
  estado: LoraEstado
  creado: string
  actualizado: string
  imagenes: number
  ajustes: LoraAjustes
  version: number
  archivo: string | null
  mb: number | null
  portada_url: string | null
  personaje: string
  ultimo_entrenamiento: LoraEntrenamiento | null
  checkpoints: LoraCheckpoint[]
  pruebas_n: number
}

export interface LoraDatasetItem {
  archivo: string
  origen: string
  descripcion: string
  ancho: number
  alto: number
  url: string | null
}

export interface LoraMuestra {
  paso: number
  indice: number
  url: string | null
}

export interface LoraPrueba {
  archivo: string
  prompt: string
  fuerza: number
  semilla: number
  ancho: number
  alto: number
  cfg: number
  checkpoint: string
  gen_sec: number
  creado: string
  url: string | null
}

export interface LoraDetail extends LoraItem {
  dataset: LoraDatasetItem[]
  muestras: LoraMuestra[]
  pruebas: LoraPrueba[]
  entrenamientos: LoraEntrenamiento[]
  dir: string
}

/** El entrenamiento en marcha: uno a la vez en todo el servidor (puede ser de otro proyecto). */
export interface LoraJob {
  running: boolean
  proyecto?: string
  nombre?: string
  version?: number
  fase?: string
  paso?: number
  pasos?: number
  resolucion?: number[]
  perdida?: number | null
  restante_seg?: number
  transcurrido?: string
  inicio?: string
  fin?: string
  segundos?: number
  vram_base_mb?: number
  vram_pico_mb?: number
  vram_mb?: number
  mensaje?: string
  avisos?: string[]
  resultado?: 'listo' | 'parado' | 'error'
  error?: string
  huerfano?: boolean
}

export interface LoraInstall {
  ok: boolean
  faltan: string[]
  ai_toolkit: string
  commit: string
  modelo_base: string
}

export interface LoraSourceImage {
  archivo: string
  url: string | null
  ancho: number
  alto: number
  sugerencia: string
  master: boolean
  mosaico: boolean
  duplicada_de: string
}

export interface LoraSourceGroup {
  fuente: string
  tipo: 'personaje' | 'imagenes'
  nombre: string
  personaje: string
  imagenes: LoraSourceImage[]
}

export interface LoraCreateInput {
  nombre: string
  trigger: string
  imagenes: { fuente: string; archivo: string; descripcion: string }[]
  ajustes?: Partial<LoraAjustes>
  entrenar?: boolean
  prompts_muestra?: string[]
}

export interface LoraGenerateInput {
  prompt: string
  fuerza?: number
  ancho?: number
  alto?: number
  semilla?: number
  checkpoint?: string
  cfg?: number
}

export interface LorasList {
  project_id: string
  dir: string
  loras: LoraItem[]
  trabajo: LoraJob
  instalacion: LoraInstall
  ajustes_por_defecto: LoraAjustes
  aspecto: string
}

const loraUrl = (projectId: string, nombre?: string, rest = '') =>
  `/api/studio/projects/${encodeURIComponent(projectId)}/loras${nombre ? `/${encodeURIComponent(nombre)}` : ''}${rest}`

export const api = {
  authConfig: () => req<AuthConfig>('/api/studio/auth/config'),
  authGoogle: (credential: string) =>
    req<{ ok: boolean; token: string; user: StudioUser; domain: string }>('/api/studio/auth/google', {
      method: 'POST',
      body: JSON.stringify({ credential }),
    }),
  auth: (pin: string) => req<{ ok: boolean; token: string; domain: string }>('/api/studio/auth', { method: 'POST', body: JSON.stringify({ pin }) }),
  telemetry: () => req<Telemetry>('/api/studio/telemetry'),
  setGpuMode: (mode: 'full' | 'light') =>
    req<{ ok: boolean; mode: 'full' | 'light'; reserve_vram_gb: number }>('/api/studio/gpu-mode', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),
  setModules: (m: Partial<Telemetry['modules']>) => req<{ ok: boolean; modules: Telemetry['modules'] }>('/api/studio/modules', { method: 'POST', body: JSON.stringify(m) }),
  freeVram: () => req<{ ok: boolean }>('/api/studio/free-vram', { method: 'POST' }),
  cleanupScratch: () => req<{ ok: boolean; removed: number; freed_mb: number }>('/api/studio/cleanup-scratch', { method: 'POST' }),
  stopJobs: () => req<{ ok: boolean }>('/api/studio/stop', { method: 'POST' }),

  listProjects: () => req<{ projects: StudioProject[]; domain: string; google_client_id: string; allowed_emails: string[] }>('/api/studio/projects'),
  createProject: (payload: Record<string, unknown>) => req<{ ok: boolean; project: StudioProject }>('/api/studio/projects', { method: 'POST', body: JSON.stringify(payload) }),
  updateProject: (id: string, payload: Record<string, unknown>) => req<{ ok: boolean; project: StudioProject }>(`/api/studio/projects/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  uploadCatalog: (id: string, file: File) => {
    const fd = new FormData()
    fd.append('file', file)
    return req<{ ok: boolean; imported: number; total: number }>(`/api/studio/projects/${id}/upload-catalog`, { method: 'POST', body: fd })
  },

  listEpisodes: (projectId: string, status = 'ALL', q = '') => {
    const sp = new URLSearchParams()
    if (status && status !== 'ALL') sp.set('status', status)
    if (q) sp.set('q', q)
    return req<{ counts: Record<string, number>; episodes: EpisodeSummary[]; job: Telemetry['job'] }>(`/api/studio/projects/${projectId}/episodes?${sp}`)
  },
  getEpisode: (projectId: string, epNum: number) => req<EpisodeDetail>(`/api/studio/projects/${projectId}/episodes/${epNum}`),
  episodeAction: (
    projectId: string,
    epNum: number,
    action: 'produce' | 'approve' | 'revise_scene' | 'retry_scene' | 'discard' | 'generate_storyboard',
    extra: { scene_num?: number; feedback?: string; scope?: 'videos' | 'images' | 'audio' | 'subs' | 'all' } = {},
  ) =>
    req<{ ok: boolean; action: string; message?: string; summary?: string; scenes_count?: number }>(`/api/studio/projects/${projectId}/episodes/${epNum}/action`, {
      method: 'POST',
      body: JSON.stringify({ action, ...extra }),
    }),
  batchProduce: (projectId: string, count = 0) =>
    req<{ ok: boolean; action: string }>(`/api/studio/projects/${projectId}/batch-produce`, {
      method: 'POST',
      body: JSON.stringify({ count }),
    }),
  updateScene: (projectId: string, epNum: number, sceneNum: number, payload: { narration?: string; image_prompt?: string; video_prompt?: string }) =>
    req<{ ok: boolean; scene: SceneDetail }>(`/api/studio/projects/${projectId}/episodes/${epNum}/scenes/${sceneNum}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  listCharacters: (projectId: string) =>
    req<{ characters: CharacterItem[]; missing_characters?: MissingCharacterItem[] }>(`/api/studio/projects/${projectId}/characters`),
  getCharacterDetail: (projectId: string, slug: string) =>
    req<CharacterDetail>(`/api/studio/projects/${projectId}/characters/${encodeURIComponent(slug)}`),

  setCharacterMaster: (projectId: string, slug: string, filename: string) =>
    req<{ ok: boolean; slug: string; master: string }>(
      `/api/studio/projects/${projectId}/characters/${encodeURIComponent(slug)}/set-master`,
      { method: 'POST', body: JSON.stringify({ filename }) },
    ),

  deleteCharacterImage: (projectId: string, slug: string, filename: string) =>
    req<{ ok: boolean; slug: string; deleted: string }>(
      `/api/studio/projects/${projectId}/characters/${encodeURIComponent(slug)}/images/${encodeURIComponent(filename)}`,
      { method: 'DELETE' },
    ),

  deleteCharacter: (projectId: string, slug: string) =>
    req<{ ok: boolean; slug: string; message: string }>(
      `/api/studio/projects/${projectId}/characters/${encodeURIComponent(slug)}`,
      { method: 'DELETE' },
    ),

  ensureCharacter: (projectId: string, slug: string) =>
    req<{ ok: boolean; slug: string; path: string }>(`/api/studio/projects/${projectId}/characters/${slug}/ensure`, {
      method: 'POST',
    }),
  regenerateCharacter: (projectId: string, slug: string, feedback: string) =>
    req<{ ok: boolean }>(`/api/studio/projects/${projectId}/characters/${slug}/regenerate`, {
      method: 'POST',
      body: JSON.stringify({ feedback }),
    }),

  listBenchmarkModels: () =>
    req<{ models: BenchmarkModel[]; presets: BenchmarkPreset[]; style_anchors: string[] }>('/api/studio/benchmark/models'),

  /** Lanza la prueba en segundo plano: vuelve al momento, en_curso; el progreso se sigue con getBenchmarkTest. */
  runBenchmark: (payload: {
    prompt: string
    negative_prompt?: string
    model_ids: string[]
    use_style_anchor: boolean
    project_id?: string
    seccion?: BenchmarkSeccion
  }) =>
    req<{ ok: boolean; prueba: BenchmarkRun }>('/api/studio/benchmark/run', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  listBenchmarkTests: (page = 1, perPage = 20, filtro: { seccion?: BenchmarkSeccion; proyecto?: string } = {}) => {
    const q = new URLSearchParams({ page: String(page), per_page: String(perPage) })
    if (filtro.seccion) q.set('seccion', filtro.seccion)
    if (filtro.proyecto) q.set('proyecto', filtro.proyecto)
    return req<BenchmarkPage>(`/api/studio/benchmark/pruebas?${q}`)
  },

  getBenchmarkTest: (id: string) =>
    req<{ prueba: BenchmarkRun }>(`/api/studio/benchmark/pruebas/${encodeURIComponent(id)}`),

  deleteBenchmarkTest: (id: string) =>
    req<{ ok: boolean; id: string; imagenes_borradas: number }>(`/api/studio/benchmark/pruebas/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  saveBenchmarkAsCharacter: (image_path: string, slug: string, prompt?: string) =>
    req<{ ok: boolean; slug: string; path: string }>('/api/studio/benchmark/save-as-character', {
      method: 'POST',
      body: JSON.stringify({ image_path, slug, prompt: prompt || '' }),
    }),

  // ---- Voces por personaje (studio_voices.py). Cada proyecto tiene su propia biblioteca de voces.
  listVoices: (projectId: string) => req<{ voices: VoiceItem[]; dir: string }>(`/api/studio/projects/${projectId}/voices`),
  uploadVoice: (projectId: string, file: File, meta: { nombre: string; slug?: string; genero?: string; notas?: string; idioma?: string; inicio?: number; max_seg?: number; transcripcion?: string }) => {
    const fd = new FormData()
    fd.append('file', file)
    Object.entries(meta).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') fd.append(k, String(v))
    })
    return req<{ ok: boolean; voice: VoiceItem; aviso?: string }>(`/api/studio/projects/${projectId}/voices`, { method: 'POST', body: fd })
  },
  designVoice: (projectId: string, body: { nombre: string; slug?: string; instruccion: string; texto: string; idioma?: string; genero?: string; notas?: string }) =>
    req<{ ok: boolean; voice: VoiceItem; gen_sec: number }>(`/api/studio/projects/${projectId}/voices/design`, { method: 'POST', body: JSON.stringify(body) }),
  updateVoice: (projectId: string, slug: string, patch: Partial<Pick<VoiceItem, 'nombre' | 'genero' | 'notas' | 'ref_txt'>>) =>
    req<{ ok: boolean; voice: VoiceItem }>(`/api/studio/projects/${projectId}/voices/${encodeURIComponent(slug)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  getSubtitleStyle: (projectId: string) =>
    req<{ project_id: string; estilo: SubtitleStyle; por_defecto: SubtitleStyle; fuentes: string[] }>(`/api/studio/projects/${projectId}/subtitles`),
  saveSubtitleStyle: (projectId: string, estilo: SubtitleStyle) =>
    req<{ ok: boolean; estilo: SubtitleStyle }>(`/api/studio/projects/${projectId}/subtitles`, { method: 'PUT', body: JSON.stringify({ estilo }) }),
  copyVoice: (projectId: string, slug: string, destino: string, nuevoSlug?: string) =>
    req<{ ok: boolean; destino: string; voice: VoiceItem }>(`/api/studio/projects/${projectId}/voices/${encodeURIComponent(slug)}/copy`, {
      method: 'POST',
      body: JSON.stringify({ destino, slug: nuevoSlug || '' }),
    }),
  getCast: (projectId: string) => req<{ project_id: string; personajes: CastCharacter[]; voces: VoiceItem[] }>(`/api/studio/projects/${projectId}/cast`),
  putCastCharacter: (projectId: string, slug: string, data: Partial<CastCharacterInput>) =>
    req<{ ok: boolean; personaje: CastCharacter }>(`/api/studio/projects/${projectId}/cast/${encodeURIComponent(slug)}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  castSample: (projectId: string, slug: string, idioma: 'es' | 'en', texto?: string) =>
    req<{ ok: boolean; duracion: number; gen_sec: number; personaje: CastCharacter }>(
      `/api/studio/projects/${projectId}/cast/${encodeURIComponent(slug)}/sample`,
      { method: 'POST', body: JSON.stringify({ idioma, ...(texto ? { texto } : {}) }) }
    ),
  approveCast: (projectId: string, slug: string, aprobada: boolean) =>
    req<{ ok: boolean; personaje: CastCharacter }>(`/api/studio/projects/${projectId}/cast/${encodeURIComponent(slug)}/approve`, {
      method: 'POST',
      body: JSON.stringify({ aprobada }),
    }),
  linesStatus: (projectId: string) => req<LinesStatus>(`/api/studio/projects/${projectId}/lines`),
  listClips: (projectId: string, prueba = false) =>
    req<{ dir: string; clips: VoiceClip[] }>(`/api/studio/projects/${projectId}/clips${prueba ? '?prueba=true' : ''}`),
  makeClip: (projectId: string, body: ClipInput) =>
    req<{ ok: boolean; clip: VoiceClip }>(`/api/studio/projects/${projectId}/clips`, { method: 'POST', body: JSON.stringify(body) }),
  deleteClip: (projectId: string, archivo: string, prueba = false) =>
    req<{ ok: boolean; borrado: string }>(`/api/studio/projects/${projectId}/clips/${encodeURIComponent(archivo)}${prueba ? '?prueba=true' : ''}`, {
      method: 'DELETE',
    }),

  // ---- Pruebas > Modelos y Pruebas > Video (studio_pruebas.py)
  listModelos: () => req<ModelosInstalados>('/api/studio/modelos'),
  revisarModelo: (origen: string) => req<ModeloRevision>('/api/studio/modelos/revisar', { method: 'POST', body: JSON.stringify({ origen }) }),
  agregarModelo: (body: { origen: string; archivo: string; carpeta: string; nombre?: string }) =>
    req<{ ok: boolean; descarga: ModeloDescarga }>('/api/studio/modelos/agregar', { method: 'POST', body: JSON.stringify(body) }),
  listDescargas: () => req<{ descargas: ModeloDescarga[]; activas: number }>('/api/studio/modelos/descargas'),
  quitarDescarga: (id: string) =>
    req<{ ok: boolean; cancelando?: string; quitada?: string }>(`/api/studio/modelos/descargas/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listVideoPruebas: (projectId: string) =>
    req<{ pruebas: VideoPrueba[]; en_curso: string | null; duraciones: { frames: number; texto: string }[] }>(`/api/studio/projects/${projectId}/pruebas/video`),
  getVideoPrueba: (projectId: string, id: string) =>
    req<{ prueba: VideoPrueba }>(`/api/studio/projects/${projectId}/pruebas/video/${encodeURIComponent(id)}`),
  runVideoPrueba: (projectId: string, body: { fuente: string; archivo: string; prompt: string; negativo?: string; duracion: number }) =>
    req<{ ok: boolean; prueba: VideoPrueba }>(`/api/studio/projects/${projectId}/pruebas/video`, { method: 'POST', body: JSON.stringify(body) }),
  deleteVideoPrueba: (projectId: string, id: string) =>
    req<{ ok: boolean; borrada: string }>(`/api/studio/projects/${projectId}/pruebas/video/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listTemplates: (projectId: string, kind: TemplateKind) =>
    req<{ tipo: string; plantillas: PromptTemplate[]; sistema?: PromptTemplate[] }>(`/api/studio/projects/${projectId}/templates/${kind}`),
  createTemplate: (projectId: string, kind: TemplateKind, body: PromptTemplateInput) =>
    req<{ ok: boolean; plantilla: PromptTemplate }>(`/api/studio/projects/${projectId}/templates/${kind}`, { method: 'POST', body: JSON.stringify(body) }),
  updateTemplate: (projectId: string, kind: TemplateKind, id: string, body: PromptTemplateInput) =>
    req<{ ok: boolean; plantilla: PromptTemplate }>(`/api/studio/projects/${projectId}/templates/${kind}/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  deleteTemplate: (projectId: string, kind: TemplateKind, id: string) =>
    req<{ ok: boolean }>(`/api/studio/projects/${projectId}/templates/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listPhrases: (projectId: string) => req<{ frases: Phrase[] }>(`/api/studio/projects/${projectId}/phrases`),
  createPhrase: (projectId: string, body: { texto: string; idioma: 'es' | 'en'; titulo?: string }) =>
    req<{ ok: boolean; frase: Phrase }>(`/api/studio/projects/${projectId}/phrases`, { method: 'POST', body: JSON.stringify(body) }),
  updatePhrase: (projectId: string, id: string, body: { texto: string; idioma: 'es' | 'en'; titulo?: string }) =>
    req<{ ok: boolean; frase: Phrase }>(`/api/studio/projects/${projectId}/phrases/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
  deletePhrase: (projectId: string, id: string) =>
    req<{ ok: boolean }>(`/api/studio/projects/${projectId}/phrases/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // ---- Estudio de Modelado por proyecto
  listModeling: (projectId: string) =>
    req<{ assets: ModelingAsset[] }>(`/api/studio/projects/${projectId}/modeling`),
  generateModeling: (projectId: string, payload: { prompt: string; title?: string; view_preset: string; use_style_anchor: boolean }) =>
    req<{ ok: boolean; asset: ModelingAsset }>(`/api/studio/projects/${projectId}/modeling/generate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteModeling: (projectId: string, filename: string) =>
    req<{ ok: boolean; deleted: string }>(`/api/studio/projects/${projectId}/modeling/${encodeURIComponent(filename)}`, {
      method: 'DELETE',
    }),

  // ---- LoRAs del proyecto (studio_lora.py)
  listLoras: (projectId: string) => req<LorasList>(loraUrl(projectId)),
  loraJob: () => req<LoraJob>('/api/studio/loras/trabajo'),
  loraSources: (projectId: string) => req<{ project_id: string; grupos: LoraSourceGroup[] }>(loraUrl(projectId, undefined, '/fuentes')),
  createLora: (projectId: string, body: LoraCreateInput) =>
    req<{ ok: boolean; lora: LoraDetail; avisos: string[]; trabajo?: LoraJob }>(loraUrl(projectId), { method: 'POST', body: JSON.stringify(body) }),
  getLora: (projectId: string, nombre: string) => req<{ lora: LoraDetail; trabajo: LoraJob }>(loraUrl(projectId, nombre)),
  updateLora: (projectId: string, nombre: string, patch: { trigger?: string; descripciones?: Record<string, string>; ajustes?: Partial<LoraAjustes>; prompts_muestra?: string[] }) =>
    req<{ ok: boolean; lora: LoraDetail }>(loraUrl(projectId, nombre), { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteLora: (projectId: string, nombre: string) => req<{ ok: boolean; borrado: string }>(loraUrl(projectId, nombre), { method: 'DELETE' }),
  trainLora: (projectId: string, nombre: string, body: { ajustes?: Partial<LoraAjustes>; continuar?: boolean } = {}) =>
    req<{ ok: boolean; trabajo: LoraJob }>(loraUrl(projectId, nombre, '/entrenar'), { method: 'POST', body: JSON.stringify(body) }),
  stopLora: (projectId: string, nombre: string) => req<{ ok: boolean; parando: boolean }>(loraUrl(projectId, nombre, '/parar'), { method: 'POST' }),
  loraLog: (projectId: string, nombre: string, lineas = 150) =>
    req<{ archivo: string; lineas: string[]; trabajo: LoraJob }>(loraUrl(projectId, nombre, `/registro?lineas=${lineas}`)),
  generateWithLora: (projectId: string, nombre: string, body: LoraGenerateInput) =>
    req<{ ok: boolean; imagen: LoraPrueba & { ruta: string } }>(loraUrl(projectId, nombre, '/generar'), { method: 'POST', body: JSON.stringify(body) }),

  getChat: () => req<{ messages: ChatMessage[] }>('/api/studio/chat'),
  sendChat: (message: string, projectId: string) =>
    req<{ ok: boolean; reply: string; messages: ChatMessage[] }>('/api/studio/chat', {
      method: 'POST',
      body: JSON.stringify({ message, project_id: projectId }),
    }),
}
