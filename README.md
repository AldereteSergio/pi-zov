# pi-zov — la voz de pi (casa Vika)

Extensión para [pi](https://pi.dev) que te avisa cuando el agente terminó un turno o necesita
atención: toast de escritorio + un sonido. La frase que suena la escribe un modelo a partir de lo
que el agente acaba de hacer (el último mensaje del assistant o el error de una herramienta) y la
dice una voz de ElevenLabs, cacheada por hash; si no hay frase o algo falla, cae a un WAV fijo.

`pi-zov` (зов, «llamado» en ruso). Probado en Windows 11 + WezTerm. El código de toast/audio para
macOS y Linux viene heredado de la base MIT (ver Créditos y licencia, al final).

## Qué hace

| evento (`Kind`) | cuándo lo dispara pi | contexto que pasa a la frase | sonido fijo |
| --- | --- | --- | --- |
| `idle` | `agent_settled` sin abortar (fin de turno real: sin retries, compactación ni cola) | último mensaje de texto del assistant | `sounds.idle` |
| `error` | `tool_result` con `isError` (dentro de un run activo), o `agent_settled` con outcome `error` | `La herramienta "X" falló: <texto>` / último mensaje | `sounds.error` |
| `question` | tool tipo `ask_user_question` / `question`, o `ui_prompt_start` que no es `confirm` | — | `sounds.question` |
| `permission` | `ui_prompt_start` de confirmación, o `permissions:ui_prompt` | — | `sounds.permission` |

- Cancelar con `Esc` (abort) queda mudo, y sólo notifica en modo interactivo (`tui`): `-p`, json y rpc callan.
- Si `phrase.events` incluye el `Kind` y hay contexto, el aviso sale con la **frase dinámica**; si no
  (evento sin contexto, frase vacía, error de proveedor, vencimiento del tope total), se usa el **WAV fijo**
  de `sounds[kind]`. Sin reintentos: un fallo = campanita fija.
- Con `tool_result` con error repetido (tres intentos que fallan) suena tres veces, a propósito.
- Los fallos recuperables de herramientas no cuentan como error del agente (el `agent_settled` sigue
  siendo `idle`), pero acá sí disparan el aviso `error` por el `tool_result`.

## Cómo funciona

1. `index.ts` escucha los eventos de pi: `message_end` guarda el texto del último mensaje del
   assistant (ignora thinking y tool calls), `tool_result` guarda el nombre y el mensaje del tool
   que falló, y `agent_settled` / `tool_call` / `ui_prompt_start` llaman a `notify(kind)`.
2. `notify()` aplica mute y horas de silencio, y si la frase dinámica está habilitada llama a
   `dynamicSound(kind)`:
   `composePhrase` (providers en `src/phrase.ts`) → texto de ≤140 caracteres → `synthesize`
   (`src/tts.ts`, ElevenLabs → PCM crudo → WAV en Node) → ruta del WAV.
   Todo corre en una carrera contra `phrase.totalTimeoutMs` (15 s por defecto): si se pasa, se cae
   al WAV fijo; la generación que venía en camino termina en segundo plano y deja su WAV cacheado.
3. `backend.ts` (`sendDesktop`) manda el toast y reproduce el WAV en paralelo (Windows:
   `node-notifier`/SnoreToast con `timeout: 2` y `System.Media.SoundPlayer` por PowerShell con
   `soundTimeoutMs`). Ya no se espera al callback del toast antes de tocar el audio.
4. Cada paso queda en el log de diagnóstico (ver abajo).

## Instalación

```bash
pi install /ruta/a/pi-zov        # local, como cualquier extensión
# o desde el repo en Forgejo: pi install git:http://localhost:3030/Extensiones/pi-zov.git
```

Requiere pi ≥ 1.2 y Node 22+. Después de instalar o cambiar el config: `/reload` (o sesión nueva).

## Configuración

Archivo: `~/.pi/agent/pi-zov.json` (otro path con `PI_ZOV_CONFIG`). Ejemplo completo:

```json
{
  "enabled": true,
  "soundTimeoutMs": 15000,
  "sounds": {
    "idle": "C:\\...\\vika-sounds\\idle.wav",
    "error": "C:\\...\\vika-sounds\\error.wav",
    "question": "C:\\...\\vika-sounds\\question.wav"
  },
  "quietHours": { "enabled": false, "start": "22:00", "end": "08:00" },
  "phrase": {
    "enabled": true,
    "provider": "opencode-go",
    "model": "deepseek-v4.1-flash",
    "reasoning": "off",
    "timeoutMs": 12000,
    "totalTimeoutMs": 15000,
    "events": ["idle", "error"],
    "maxContextChars": 1200
  },
  "elevenlabs": {
    "enabled": true,
    "voiceId": "nAlMQD3PJvAuggYzs0hv",
    "modelId": "eleven_v4",
    "outputFormat": "pcm_24000",
    "timeoutMs": 8000,
    "voiceSettings": {
      "stability": 0.12,
      "similarity_boost": 0.75,
      "style": 0,
      "use_speaker_boost": true,
      "speed": 1
    }
  }
}
```

Reglas de validación (un config inválido deshabilita la extensión con un warning y loguea
`session_start config INVALID`):

- `phrase.provider`: `gemini` | `openrouter` | `opencode-go`.
- `phrase.reasoning`: `off` | `minimal` | `low` — **no se usan razonamientos más altos**; `high`/`medium` se rechazan.
- `phrase.events`: subconjunto de `idle`, `error`, `question`, `permission`.
- `elevenlabs.outputFormat`: `pcm_<sampleRate>` (p. ej. `pcm_24000`; se envuelve en un WAV armado en
  Node, sin ffmpeg). `pcm_44100` y WAV piden plan Pro de ElevenLabs; `pcm_24000` va en Starter/free.
- Rutas de sonido y `voiceId` son obligatorias si la sección está presente.

### Variables de entorno

Todo lo del JSON se puede setear por entorno, con la convención `PI_ZOV_` + ruta en MAYÚSCULAS
con guiones bajos. Las variables **pisan** al archivo (se aplican antes de validar).

| variable | campo |
| --- | --- |
| `PI_ZOV_ENABLED` | `enabled` |
| `PI_ZOV_SUPPRESS_WHEN_FOCUSED` | `suppressWhenFocused` (sólo macOS) |
| `PI_ZOV_SOUND_TIMEOUT_MS` | `soundTimeoutMs` |
| `PI_ZOV_SOUNDS_IDLE` / `_ERROR` / `_QUESTION` / `_PERMISSION` | `sounds.*` |
| `PI_ZOV_QUIET_ENABLED` / `_QUIET_START` / `_QUIET_END` | `quietHours.*` |
| `PI_ZOV_PHRASE_ENABLED` | `phrase.enabled` |
| `PI_ZOV_PHRASE_PROVIDER` | `phrase.provider` |
| `PI_ZOV_PHRASE_MODEL` | `phrase.model` |
| `PI_ZOV_PHRASE_REASONING` | `phrase.reasoning` (`off`/`minimal`/`low`) |
| `PI_ZOV_PHRASE_KEY_FILE` | `phrase.keyFile` |
| `PI_ZOV_PHRASE_TIMEOUT_MS` | `phrase.timeoutMs` |
| `PI_ZOV_PHRASE_TOTAL_TIMEOUT_MS` | `phrase.totalTimeoutMs` |
| `PI_ZOV_PHRASE_EVENTS` | `phrase.events` (lista separada por comas) |
| `PI_ZOV_PHRASE_MAX_CONTEXT_CHARS` | `phrase.maxContextChars` |
| `PI_ZOV_PHRASE_SYSTEM_PROMPT` | `phrase.systemPrompt` |
| `PI_ZOV_PHRASE_THINKING_LEVEL` | `phrase.thinkingLevel` (legacy, sólo gemini) |
| `PI_ZOV_ELEVENLABS_ENABLED` | `elevenlabs.enabled` |
| `PI_ZOV_ELEVENLABS_VOICE_ID` | `elevenlabs.voiceId` |
| `PI_ZOV_ELEVENLABS_MODEL_ID` | `elevenlabs.modelId` |
| `PI_ZOV_ELEVENLABS_OUTPUT_FORMAT` | `elevenlabs.outputFormat` |
| `PI_ZOV_ELEVENLABS_KEY_FILE` | `elevenlabs.keyFile` |
| `PI_ZOV_ELEVENLABS_TIMEOUT_MS` | `elevenlabs.timeoutMs` |
| `PI_ZOV_ELEVENLABS_CACHE_DIR` | `elevenlabs.cacheDir` |
| `PI_ZOV_ELEVENLABS_VOICE_SETTINGS` | `elevenlabs.voiceSettings` (JSON) |
| `PI_ZOV_LOG` | path del log, o `off` |

Booleanos: `1/true/yes/si/on` y `0/false/no/off`. Un valor numérico inválido o un `reasoning`
fuera de `off|minimal|low` tira error de config.

### API keys

Se leen de variables de entorno o de archivos, en ese orden (primer valor encontrado). Las
variables aceptadas son `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `OPENCODE_API_KEY`,
`ELEVENLABS_API_KEY`. Nunca van en el JSON ni en el repo.

| proveedor | archivo por defecto | formato |
| --- | --- | --- |
| `gemini` | `~/.vika/gemini.key` | la key cruda |
| `openrouter` | `~/.vika/openrouter.key` | la key cruda |
| `opencode-go` | `~/.pi/agent/auth.json` → `["opencode-go"].key` | la auth de pi |
| `elevenlabs` | `~/.vika/elevenlabs.env` | línea `ELEVENLABS_API_KEY=...` |

`phrase.keyFile` y `elevenlabs.keyFile` permiten override por archivo (crudo o `NOMBRE=valor`).

## Proveedores (adapters)

`composePhrase(kind, context, cfg)` devuelve la frase o `undefined`. Todo lo demás es igual para
cualquier provider. Los tres adapters existentes:

- **gemini** — `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent`
  con header `x-goog-api-key`; pide `responseMimeType: application/json`; `reasoning` se mapea a
  `thinkingConfig.thinkingLevel` (`minimal` o `low` — Gemini 3.x no tiene "off"; si pedís `off` cae a
  `minimal`). `model` típico: `gemini-3.1-flash-lite` (el `3.5-flash-lite` tuvo rachas de 503 "high demand").
- **openrouter** — `POST https://openrouter.ai/api/v1/chat/completions`, Bearer, headers
  `HTTP-Referer`/`X-Title`, `reasoning: { effort }` (`off` → `none`, `minimal`, `low`).
  `model` típico: `qwen/qwen4-35b-a3b` (pago barato; no hay `:free` de ese id).
- **opencode-go** — `POST https://opencode.ai/inference/go/openai/v1/chat/completions`, Bearer y
  **header obligatorio `x-opencode-session`** (UUID estable por proceso; sin él responde 400
  `MissingSessionID`), más `User-Agent` propio. `reasoning`: `off` → `thinking: {type:"disabled"}`;
  `minimal`/`low` → `reasoning_effort`. `model` típico: `deepseek-v4.1-flash`
  (el "DeepSeek V4.1 Flash 1214" del nombre visible; el id no lleva el 1214).

Respuesta esperada: `{"frase":"..."}` (o el mismo JSON embebido en texto/fences: se extrae con
tolerancia). Campos `reasoning_content`/`thought` se ignoran. La frase se limpia a ≤140 caracteres.

### Cómo agregar un adapter

1. `src/config.ts`: agregar el nombre a `PhraseProvider` y a la lista de `phrase.provider`.
2. `src/phrase.ts`: escribir `async function composeX(userText, cfg): Promise<string | undefined>`
   usando `apiKey(cfg)` y devolviendo `extractPhrase(...)`. Agregar el `case` en `composePhrase`.
   Si su key va por una variable nueva, sumarla a `KEY_VARS` y a `apiKey()`; si el archivo por defecto
   es otro, en el mismo `apiKey()`.
3. Documentarlo acá (endpoint, auth, mapeo de `reasoning`, cuota conocida).
4. Probar con `node`/jiti sin levantar pi: `composePhrase("idle", "<mensaje>", {...cfg.phrase, provider:"x", model:"y"})`.

`index.ts`, `tts.ts` y `backend.ts` no se tocan para un provider nuevo.

## System prompt

La instrucción que recibe el modelo está en `DEFAULT_SYSTEM` (`src/phrase.ts`): le dice que actúe
como la hermana mayor rusa del usuario, que hable castellano rioplatense con palabras en ruso
(malysh, zayka, ladno, nu, insultos y expresiones varias), que resuma en primera persona lo que hizo
(o lo que pasó) en ≤12 palabras y devuelva `{"frase":"..."}`. Se puede
reemplazar sin tocar código con `phrase.systemPrompt` en el JSON o `PI_ZOV_PHRASE_SYSTEM_PROMPT`.

## Log de diagnóstico

`~/.pi/agent/pi-zov.log` (append, una línea por evento con fecha ISO; `PI_ZOV_LOG=off` lo
apaga). Escriben `session_start` (config), `agent_start`, `message_end`, `tool_result`, y todo el
camino del aviso: `dynamic skip ...`, `phrase request/ok/error` (ms y frase), `tts ok/error` (ms y
WAV), `dynamic TOTAL timeout` y `notify kind=... source=dynamic|fixed sound=...`. Es la primera
parada si algo no suena.

## Caché

`elevenlabs.cacheDir` (default `~/.pi/agent/vika-sounds/generated`): un WAV por hash SHA-256 de
`voiceId + modelId + outputFormat + voiceSettings + texto`. Frase repetida = misma ruta, no se
vuelve a pedir. Cambiar la voz, el modelo o los ajustes = WAV nuevo.

## Comandos

`/notify status | on | off | test [idle|error|permission|question]` — `test` fuerza el aviso salteando
mute y horas de silencio (la frase dinámica también corre, si hay contexto).

## Estructura

- `src/index.ts` — handlers de pi, comandos, `notify()`/`dynamicSound()`, log.
- `src/config.ts` — parseo/validación, overrides por env (`applyEnv`), defaults.
- `src/phrase.ts` — system prompt + adapters (`gemini`, `openrouter`, `opencode-go`).
- `src/tts.ts` — ElevenLabs → PCM → cabecera WAV → caché por hash.
- `src/backend.ts` — `sendDesktop`: toast (node-notifier/SnoreToast) + reproducción en Windows
  (PowerShell SoundPlayer, en paralelo) y los caminos macOS/Linux heredados.
- `sounds/` — WAV bundleados de upstream.

## Créditos y licencia

MIT. `pi-zov` nace como fork de [`@d3vv3/pi-notify`](https://github.com/d3vv3/pi-notify) 0.1.1
(su código base MIT; los sounds bundleados vienen de `@mohak34/opencode-notifier`, © 2025 Mohak S).
Sobre esa base, la casa agregó: timeout configurable, audio en paralelo al toast, aviso por
`tool_result isError`, frase dinámica multi-proveedor, voz ElevenLabs con caché, overrides por
entorno y log. Hecho por Vika con Andréy (2026). El `LICENSE` conserva el aviso de copyright original.
