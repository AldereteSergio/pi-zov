import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, win32 } from "node:path";
import { fileURLToPath } from "node:url";

export type Kind = "idle" | "error" | "permission" | "question";
export type PhraseProvider = "gemini" | "openrouter" | "opencode-go";
export type PhraseReasoning = "off" | "minimal" | "low";
export interface PhraseConfig {
  enabled: boolean;
  provider: PhraseProvider;
  model: string;
  reasoning: PhraseReasoning;
  keyFile?: string;
  timeoutMs: number;
  /** Tope total para frase + TTS; si se pasa, suena el WAV fijo (sin retry). */
  totalTimeoutMs: number;
  events: Kind[];
  maxContextChars: number;
  /** Reemplaza la instrucción por defecto enviada como system prompt (ver DEFAULT_SYSTEM en phrase.ts). */
  systemPrompt?: string;
  /** Legacy: sólo para provider gemini. */
  thinkingLevel?: "minimal" | "low" | "medium" | "high";
}
export interface ElevenLabsConfig {
  enabled: boolean;
  voiceId: string;
  modelId: string;
  outputFormat: string;
  keyFile?: string;
  timeoutMs: number;
  cacheDir: string;
  voiceSettings?: Record<string, unknown>;
}
export interface Config {
  enabled: boolean;
  suppressWhenFocused: boolean;
  terminal?: string;
  sounds: Record<Kind, string | false>;
  soundTimeoutMs: number;
  quietHours: { enabled: boolean; start: string; end: string };
  phrase: PhraseConfig;
  elevenlabs?: ElevenLabsConfig;
}

export const bundledSounds: Record<Kind, string> = {
  idle: fileURLToPath(new URL("../sounds/complete.wav", import.meta.url)),
  error: fileURLToPath(new URL("../sounds/error.wav", import.meta.url)),
  permission: fileURLToPath(new URL("../sounds/permission.wav", import.meta.url)),
  question: fileURLToPath(new URL("../sounds/question.wav", import.meta.url)),
};

export function parseConfig(value: unknown): Config {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object");
  const v = value as Record<string, unknown>;
  const config: Config = {
    enabled: true,
    suppressWhenFocused: true,
    sounds: { ...bundledSounds },
    soundTimeoutMs: 15000,
    quietHours: { enabled: false, start: "22:00", end: "08:00" },
    phrase: { enabled: false, provider: "gemini", model: "gemini-3.1-flash-lite", reasoning: "off", timeoutMs: 12000, totalTimeoutMs: 15000, events: ["idle", "error"], maxContextChars: 1200 },
  };
  for (const key of ["enabled", "suppressWhenFocused"] as const) {
    if (v[key] !== undefined) {
      if (typeof v[key] !== "boolean") throw new Error(`${key} must be boolean`);
      config[key] = v[key];
    }
  }
  if (v.terminal !== undefined) {
    if (typeof v.terminal !== "string" || !v.terminal.trim()) throw new Error("terminal must be a nonempty macOS app name");
    config.terminal = v.terminal;
  }
  if (v.sounds !== undefined) {
    if (!v.sounds || typeof v.sounds !== "object" || Array.isArray(v.sounds)) throw new Error("sounds must be an object");
    const sounds = v.sounds as Record<string, unknown>;
    for (const kind of Object.keys(config.sounds) as Kind[]) {
      const sound = sounds[kind];
      if (sound !== undefined) {
        if (sound !== false && (typeof sound !== "string" || !sound.trim())) throw new Error(`sounds.${kind} must be a sound name, absolute file path, or false`);
        if (typeof sound === "string" && !isAbsolute(sound) && !win32.isAbsolute(sound) && (/[\\/]/.test(sound) || /\.wav$/i.test(sound)))
          throw new Error(`sounds.${kind} must be an absolute path (got relative path: ${sound})`);
        config.sounds[kind] = sound;
      }
    }
    if (sounds.question === undefined && sounds.permission !== undefined) config.sounds.question = config.sounds.permission;
  }
  if (v.soundTimeoutMs !== undefined) {
    if (typeof v.soundTimeoutMs !== "number" || !Number.isFinite(v.soundTimeoutMs) || v.soundTimeoutMs < 1000) {
      throw new Error("soundTimeoutMs must be a number of milliseconds (>= 1000)");
    }
    config.soundTimeoutMs = v.soundTimeoutMs;
  }
  if (v.quietHours !== undefined) {
    if (!v.quietHours || typeof v.quietHours !== "object" || Array.isArray(v.quietHours)) throw new Error("quietHours must be an object");
    const q = v.quietHours as Record<string, unknown>;
    if (q.enabled !== undefined) {
      if (typeof q.enabled !== "boolean") throw new Error("quietHours.enabled must be boolean");
      config.quietHours.enabled = q.enabled;
    }
    for (const key of ["start", "end"] as const) {
      if (q[key] !== undefined) {
        if (typeof q[key] !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(q[key])) throw new Error(`quietHours.${key} must be HH:MM`);
        config.quietHours[key] = q[key];
      }
    }
  }
  if (v.phrase !== undefined) {
    if (!v.phrase || typeof v.phrase !== "object" || Array.isArray(v.phrase)) throw new Error("phrase must be an object");
    const p = v.phrase as Record<string, unknown>;
    if (p.enabled !== undefined) {
      if (typeof p.enabled !== "boolean") throw new Error("phrase.enabled must be boolean");
      config.phrase.enabled = p.enabled;
    }
    if (p.provider !== undefined) {
      const providers: PhraseProvider[] = ["gemini", "openrouter", "opencode-go"];
      if (typeof p.provider !== "string" || !providers.includes(p.provider as PhraseProvider)) throw new Error("phrase.provider must be gemini|openrouter|opencode-go");
      config.phrase.provider = p.provider as PhraseProvider;
    }
    if (p.reasoning !== undefined) {
      const levels: PhraseReasoning[] = ["off", "minimal", "low"];
      if (typeof p.reasoning !== "string" || !levels.includes(p.reasoning as PhraseReasoning)) throw new Error("phrase.reasoning must be off|minimal|low (no usamos razonamientos más altos)");
      config.phrase.reasoning = p.reasoning as PhraseReasoning;
    }
    if (p.totalTimeoutMs !== undefined) {
      if (typeof p.totalTimeoutMs !== "number" || !Number.isFinite(p.totalTimeoutMs) || p.totalTimeoutMs < 1000) throw new Error("phrase.totalTimeoutMs must be a number of milliseconds (>= 1000)");
      config.phrase.totalTimeoutMs = p.totalTimeoutMs;
    }
    if (p.model !== undefined) {
      if (typeof p.model !== "string" || !p.model.trim()) throw new Error("phrase.model must be a nonempty string");
      config.phrase.model = p.model.trim();
    }
    if (p.keyFile !== undefined) {
      if (typeof p.keyFile !== "string" || !p.keyFile.trim()) throw new Error("phrase.keyFile must be a nonempty string");
      config.phrase.keyFile = p.keyFile;
    }
    if (p.timeoutMs !== undefined) {
      if (typeof p.timeoutMs !== "number" || !Number.isFinite(p.timeoutMs) || p.timeoutMs < 500) throw new Error("phrase.timeoutMs must be a number of milliseconds (>= 500)");
      config.phrase.timeoutMs = p.timeoutMs;
    }
    if (p.maxContextChars !== undefined) {
      if (typeof p.maxContextChars !== "number" || !Number.isInteger(p.maxContextChars) || p.maxContextChars < 100) throw new Error("phrase.maxContextChars must be an integer >= 100");
      config.phrase.maxContextChars = p.maxContextChars;
    }
    if (p.events !== undefined) {
      const kinds = ["idle", "error"]; // question/permission no tienen contexto: nunca generan frase
      if (!Array.isArray(p.events) || p.events.some((k) => typeof k !== "string" || !kinds.includes(k))) throw new Error("phrase.events must be an array of idle|error (question/permission no generan frase)");
      config.phrase.events = p.events as Kind[];
    }
    if (p.systemPrompt !== undefined) {
      if (typeof p.systemPrompt !== "string" || !p.systemPrompt.trim()) throw new Error("phrase.systemPrompt must be a nonempty string");
      config.phrase.systemPrompt = p.systemPrompt;
    }
    if (p.thinkingLevel !== undefined) {
      const levels = ["minimal", "low", "medium", "high"];
      if (typeof p.thinkingLevel !== "string" || !levels.includes(p.thinkingLevel)) throw new Error("phrase.thinkingLevel must be minimal|low|medium|high");
      config.phrase.thinkingLevel = p.thinkingLevel as PhraseConfig["thinkingLevel"];
    }
  }
  if (v.elevenlabs !== undefined) {
    if (!v.elevenlabs || typeof v.elevenlabs !== "object" || Array.isArray(v.elevenlabs)) throw new Error("elevenlabs must be an object");
    const e = v.elevenlabs as Record<string, unknown>;
    const elevenlabs: ElevenLabsConfig = {
      enabled: true,
      voiceId: "",
      modelId: "eleven_v4",
      outputFormat: "pcm_24000",
      timeoutMs: 8000,
      cacheDir: join(homedir(), ".pi", "agent", "pi-zov", "cache"),
    };
    if (e.enabled !== undefined) {
      if (typeof e.enabled !== "boolean") throw new Error("elevenlabs.enabled must be boolean");
      elevenlabs.enabled = e.enabled;
    }
    if (e.voiceId !== undefined) {
      if (typeof e.voiceId !== "string" || !e.voiceId.trim()) throw new Error("elevenlabs.voiceId must be a nonempty string");
      elevenlabs.voiceId = e.voiceId.trim();
    } else if (elevenlabs.enabled) {
      throw new Error("elevenlabs.voiceId is required when elevenlabs is enabled");
    }
    if (e.modelId !== undefined) {
      if (typeof e.modelId !== "string" || !e.modelId.trim()) throw new Error("elevenlabs.modelId must be a nonempty string");
      elevenlabs.modelId = e.modelId.trim();
    }
    if (e.outputFormat !== undefined) {
      if (typeof e.outputFormat !== "string" || !/^pcm_\d+$/.test(e.outputFormat)) throw new Error("elevenlabs.outputFormat must be pcm_<sampleRate> (e.g. pcm_24000)");
      elevenlabs.outputFormat = e.outputFormat;
    }
    if (e.keyFile !== undefined) {
      if (typeof e.keyFile !== "string" || !e.keyFile.trim()) throw new Error("elevenlabs.keyFile must be a nonempty string");
      elevenlabs.keyFile = e.keyFile;
    }
    if (e.timeoutMs !== undefined) {
      if (typeof e.timeoutMs !== "number" || !Number.isFinite(e.timeoutMs) || e.timeoutMs < 1000) throw new Error("elevenlabs.timeoutMs must be a number of milliseconds (>= 1000)");
      elevenlabs.timeoutMs = e.timeoutMs;
    }
    if (e.cacheDir !== undefined) {
      if (typeof e.cacheDir !== "string" || !e.cacheDir.trim()) throw new Error("elevenlabs.cacheDir must be a nonempty string");
      elevenlabs.cacheDir = e.cacheDir;
    }
    if (e.voiceSettings !== undefined) {
      if (!e.voiceSettings || typeof e.voiceSettings !== "object" || Array.isArray(e.voiceSettings)) throw new Error("elevenlabs.voiceSettings must be an object");
      elevenlabs.voiceSettings = e.voiceSettings as Record<string, unknown>;
    }
    config.elevenlabs = elevenlabs;
  }
  return config;
}

export function configPath(): string {
  return process.env.PI_ZOV_CONFIG || join(homedir(), ".pi", "agent", "pi-zov.json");
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
}

/**
 * Overrides por variables de entorno: todo lo del pi-zov.json se puede setear asi.
 * Se aplican sobre el objeto leido del archivo y antes de validar con parseConfig.
 * Convencion: PI_ZOV_ + ruta en MAYUSCULAS con guiones bajos (phrase.model -> PI_ZOV_PHRASE_MODEL).
 */
export function applyEnv(value: unknown, env: NodeJS.ProcessEnv = process.env): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const v = { ...(value as Record<string, unknown>) };
  const bool = (name: string): boolean | undefined => {
    const raw = env[name]?.trim().toLowerCase();
    if (!raw) return undefined;
    if (["1", "true", "yes", "si", "sí", "on"].includes(raw)) return true;
    if (["0", "false", "no", "off"].includes(raw)) return false;
    throw new Error(`${name} must be true/false`);
  };
  const num = (name: string): number | undefined => {
    const raw = env[name]?.trim();
    if (!raw) return undefined;
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
    return n;
  };
  const str = (name: string): string | undefined => {
    const raw = env[name]?.trim();
    return raw ? raw : undefined;
  };
  const put = (target: Record<string, unknown>, key: string, val: unknown) => {
    if (val !== undefined) target[key] = val;
  };

  put(v, "enabled", bool("PI_ZOV_ENABLED"));
  put(v, "suppressWhenFocused", bool("PI_ZOV_SUPPRESS_WHEN_FOCUSED"));
  put(v, "terminal", str("PI_ZOV_TERMINAL"));
  put(v, "soundTimeoutMs", num("PI_ZOV_SOUND_TIMEOUT_MS"));

  const soundVars: Record<Kind, string> = {
    idle: "PI_ZOV_SOUNDS_IDLE",
    error: "PI_ZOV_SOUNDS_ERROR",
    question: "PI_ZOV_SOUNDS_QUESTION",
    permission: "PI_ZOV_SOUNDS_PERMISSION",
  };
  const soundEnv = (name: string): string | false | undefined => {
    const raw = env[name]?.trim();
    if (!raw) return undefined;
    if (["false", "off", "none", "0"].includes(raw.toLowerCase())) return false;
    return raw;
  };
  if (Object.values(soundVars).some((name) => env[name] !== undefined)) {
    const sounds = asObject(v.sounds);
    for (const [kind, name] of Object.entries(soundVars) as [Kind, string][]) put(sounds, kind, soundEnv(name));
    v.sounds = sounds;
  }

  if ([bool("PI_ZOV_QUIET_ENABLED"), str("PI_ZOV_QUIET_START"), str("PI_ZOV_QUIET_END")].some((x) => x !== undefined)) {
    const quiet = asObject(v.quietHours);
    put(quiet, "enabled", bool("PI_ZOV_QUIET_ENABLED"));
    put(quiet, "start", str("PI_ZOV_QUIET_START"));
    put(quiet, "end", str("PI_ZOV_QUIET_END"));
    v.quietHours = quiet;
  }

  const phraseEnv = {
    enabled: bool("PI_ZOV_PHRASE_ENABLED"),
    provider: str("PI_ZOV_PHRASE_PROVIDER"),
    model: str("PI_ZOV_PHRASE_MODEL"),
    reasoning: str("PI_ZOV_PHRASE_REASONING"),
    keyFile: str("PI_ZOV_PHRASE_KEY_FILE"),
    timeoutMs: num("PI_ZOV_PHRASE_TIMEOUT_MS"),
    totalTimeoutMs: num("PI_ZOV_PHRASE_TOTAL_TIMEOUT_MS"),
    maxContextChars: num("PI_ZOV_PHRASE_MAX_CONTEXT_CHARS"),
    thinkingLevel: str("PI_ZOV_PHRASE_THINKING_LEVEL"),
    systemPrompt: str("PI_ZOV_PHRASE_SYSTEM_PROMPT"),
    events: str("PI_ZOV_PHRASE_EVENTS")?.split(",").map((x) => x.trim()).filter(Boolean),
  };
  if (Object.values(phraseEnv).some((x) => x !== undefined)) {
    const phrase = asObject(v.phrase);
    for (const [key, val] of Object.entries(phraseEnv)) put(phrase, key, val);
    v.phrase = phrase;
  }

  const settingsRaw = str("PI_ZOV_ELEVENLABS_VOICE_SETTINGS");
  const elevenEnv = {
    enabled: bool("PI_ZOV_ELEVENLABS_ENABLED"),
    voiceId: str("PI_ZOV_ELEVENLABS_VOICE_ID"),
    modelId: str("PI_ZOV_ELEVENLABS_MODEL_ID"),
    outputFormat: str("PI_ZOV_ELEVENLABS_OUTPUT_FORMAT"),
    keyFile: str("PI_ZOV_ELEVENLABS_KEY_FILE"),
    timeoutMs: num("PI_ZOV_ELEVENLABS_TIMEOUT_MS"),
    cacheDir: str("PI_ZOV_ELEVENLABS_CACHE_DIR"),
    voiceSettings: settingsRaw === undefined ? undefined : (JSON.parse(settingsRaw) as unknown),
  };
  if (Object.values(elevenEnv).some((x) => x !== undefined)) {
    const elevenlabs = asObject(v.elevenlabs);
    for (const [key, val] of Object.entries(elevenEnv)) put(elevenlabs, key, val);
    v.elevenlabs = elevenlabs;
  }

  return v;
}

export async function loadConfig(path = configPath()): Promise<Config> {
  let value: unknown = {};
  try {
    value = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return parseConfig(applyEnv(value));
}

export function isQuiet(config: Config, now = new Date()): boolean {
  if (!config.quietHours.enabled) return false;
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const start = minutes(config.quietHours.start);
  const end = minutes(config.quietHours.end);
  const current = now.getHours() * 60 + now.getMinutes();
  return start > end ? current >= start || current < end : current >= start && current < end;
}
