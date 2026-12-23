<img src="https://raw.githubusercontent.com/AldereteSergio/pi-zov/main/assets/pi-zov-banner.webp" alt="PI-ZOV — voice notifications for pi" width="100%">

# pi-zov — la voz de pi

Extensión para [pi](https://pi.dev) que te avisa cuando el agente terminó un turno o necesita
atención: toast de escritorio + un sonido. La frase que suena la escribe un modelo a partir de la
última respuesta del assistant (o del error de una herramienta) y la dice una voz de ElevenLabs,
cacheada por hash; si no hay frase o algo falla, cae a un WAV fijo.

`pi-zov` (зов, «llamado» en ruso). Probado en Windows 11 + WezTerm; el código de toast/audio para
macOS y Linux se hereda de la base MIT (ver Créditos y licencia, al final).

## El video (70 s)

https://github.com/user-attachments/assets/efc5c8e5-0076-4f0d-a4ee-3f789aa461d4

## Qué hace

| evento (`Kind`) | cuándo lo dispara pi | contexto que pasa a la frase | sonido fijo |
| --- | --- | --- | --- |
| `idle` | `agent_settled` sin abortar (fin de turno real: sin retries, compactación ni cola) | último mensaje de texto del assistant | `sounds.idle` |
| `error` | `tool_result` con `isError` (dentro de un run activo), o `agent_settled` con outcome `error` | `La herramienta "X" falló: <texto>` / último mensaje | `sounds.error` |
| `question` | tool tipo `ask_user_question` / `question`, o `ui_prompt_start` que no es `confirm` | — | `sounds.question` |
| `permission` | `ui_prompt_start` de confirmación (`kind: "confirm"`) | — | `sounds.permission` |

- Cancelar con `Esc` (abort) queda mudo, y sólo notifica en modo interactivo (`tui`): `-p`, json y rpc callan.
- Si `phrase.events` incluye el `Kind` y hay contexto, el aviso sale con la **frase dinámica**; si no
  (evento sin contexto, frase vacía, error de proveedor, vencimiento del tope total), se usa el **WAV fijo**
  de `sounds[kind]`. Sin reintentos: un fallo = campanita fija. `phrase.events` sólo acepta `idle` y
  `error`: `question` y `permission` no tienen contexto que resumir y van siempre con su WAV fijo.
- Con `tool_result` con error repetido (tres intentos que fallan) suena tres veces, a propósito.
- Los fallos recuperables de herramientas no cuentan como error del agente (el `agent_settled` sigue
  siendo `idle`), pero acá sí disparan el aviso `error` por el `tool_result`.

## Cómo funciona

<img src="https://raw.githubusercontent.com/AldereteSergio/pi-zov/main/assets/pipeline.svg" alt="Diagrama del pipeline de pi-zov: los eventos de pi (message_end, tool_result isError, agent_settled, tool_call/ui_prompt_start) pasan por el gate (solo modo tui, habilitado, fuera de quietHours, no abortado); idle y error con contexto entran al pipeline dinámico — un LLM escribe la frase y ElevenLabs la vuelve un WAV, con deadline total de 15 s —; question y permission, y cualquier fallo o vencimiento, caen al WAV fijo sounds[kind] sin reintentos; el WAV elegido va a sendDesktop, que lanza toast y sonido en paralelo; cada etapa escribe en el log." width="100%">

*Cómo leerlo*: la línea **roja sólida** es el camino dinámico (frase + voz); la **verde punteada**, el fallback al WAV fijo; el **corchete rojo punteado** es el deadline total (`totalTimeoutMs`, 15 s): si vence se oye el WAV fijo, pero la generación sigue en segundo plano y deja su WAV cacheado; la **tira oscura** del pie es el log, transversal a todas las etapas (no es un paso más). Las etiquetas del diagrama van en inglés a propósito (igual que el banner) para que lo lea cualquiera; el original editable es `assets/pipeline.svg`.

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
pi install npm:pi-zov            # desde npm (paquete público)

# o desde un checkout local: pi NO instala las deps de paquetes locales, corré npm antes
npm install --omit=dev
pi install /ruta/a/pi-zov
```

Requiere pi ≥ 1.2.0 y Node `^22.22.2 || ^24.15.0 || >=26` (lo que declara `engines`; el propio pi pide Node ≥22.19). Después de instalar o cambiar el config: `/reload` (o sesión nueva).

Requisitos por plataforma: **Windows** probado (toast vía node-notifier/SnoreToast y audio por
`System.Media.SoundPlayer` de PowerShell). En **Linux** el upstream usa `notify-send` y `paplay`;
en **macOS**, `osascript` y `afplay` — no probados en este fork.

## Configuración

Archivo: `~/.pi/agent/pi-zov.json` (otro path con `PI_ZOV_CONFIG`). Ejemplo completo:

```json
{
  "enabled": true,
  "soundTimeoutMs": 15000,
  "sounds": {
    "idle": "C:\\Users\\tu-usuario\\sonidos\\idle.wav",
    "error": "C:\\Users\\tu-usuario\\sonidos\\error.wav",
    "question": "C:\\Users\\tu-usuario\\sonidos\\question.wav"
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
    "voiceId": "<voiceId de tu voz en ElevenLabs>",
    "modelId": "eleven_v4",
    "outputFormat": "pcm_24000",
    "timeoutMs": 8000,
    "voiceSettings": {
      "stability": 0.5,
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

- `phrase.provider`: `gemini` | `openrouter` | `opencode-go`. `phrase.model` default: `gemini-3.1-flash-lite`.
- `phrase.reasoning`: `off` | `minimal` | `low` — **no se usan razonamientos más altos**; `high`/`medium`
  se rechazan. `phrase.thinkingLevel` (legacy) sólo aplica a `gemini` y pisa a `reasoning` si se define.
- `phrase.events`: subconjunto de `idle`, `error` (los únicos con contexto).
- `elevenlabs.outputFormat`: `pcm_<sampleRate>` (p. ej. `pcm_24000`; se envuelve en un WAV armado en
  Node, sin ffmpeg). `pcm_44100` y WAV piden plan Pro de ElevenLabs; `pcm_24000` va en Starter/free.
- `elevenlabs.voiceId` es obligatorio sólo si `elevenlabs.enabled` es `true`.
- `sounds.*`: default los WAV bundleados del paquete; cada uno admite ruta **absoluta** a un WAV,
  `false` (silencio) o un nombre de sonido de sistema (sólo macOS de verdad; Windows suena el
  sonido estándar). Una ruta relativa (con `/`, `\` o `.wav`) se rechaza. `~` no se expande.
- `elevenlabs.cacheDir` default: `~/.pi/agent/pi-zov/cache`.
- Config inválida: la extensión se deshabilita entera con warning + `session_start config INVALID` en el log.

### Variables de entorno

Todo lo del JSON se puede setear por entorno, con la convención `PI_ZOV_` + ruta en MAYÚSCULAS
con guiones bajos. Las variables **pisan** al archivo (se aplican antes de validar).

Además de las de la tabla, `PI_ZOV_CONFIG` (path del JSON) y `PI_ZOV_LOG` (path del log o `off`)
se leen directo. Todas las tabuladas son opcionales; si no hay variable, vale el JSON o el default.

| variable | campo |
| --- | --- |
| `PI_ZOV_ENABLED` | `enabled` |
| `PI_ZOV_SUPPRESS_WHEN_FOCUSED` | `suppressWhenFocused` (sólo macOS) |
| `PI_ZOV_TERMINAL` | `terminal` (nombre de app de terminal, override macOS) |
| `PI_ZOV_SOUND_TIMEOUT_MS` | `soundTimeoutMs` |
| `PI_ZOV_SOUNDS_IDLE` / `_ERROR` / `_QUESTION` / `_PERMISSION` | `sounds.*` (`false`/`off`/`none`/`0` = silencio) |
| `PI_ZOV_QUIET_ENABLED` / `_QUIET_START` / `_QUIET_END` | `quietHours.*` |
| `PI_ZOV_PHRASE_ENABLED` | `phrase.enabled` |
| `PI_ZOV_PHRASE_PROVIDER` | `phrase.provider` |
| `PI_ZOV_PHRASE_MODEL` | `phrase.model` |
| `PI_ZOV_PHRASE_REASONING` | `phrase.reasoning` (`off`/`minimal`/`low`) |
| `PI_ZOV_PHRASE_KEY_FILE` | `phrase.keyFile` |
| `PI_ZOV_PHRASE_TIMEOUT_MS` | `phrase.timeoutMs` |
| `PI_ZOV_PHRASE_TOTAL_TIMEOUT_MS` | `phrase.totalTimeoutMs` |
| `PI_ZOV_PHRASE_EVENTS` | `phrase.events` (lista separada por comas: `idle,error`) |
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

Booleanos: `1/true/yes/si/on` y `0/false/no/off`. Un valor numérico inválido o un `reasoning`
fuera de `off|minimal|low` tira error de config.

### API keys

Se leen de variables de entorno o de archivos, en ese orden (primer valor encontrado). Las
variables aceptadas son `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `OPENCODE_API_KEY`,
`ELEVENLABS_API_KEY`. Nunca van en el JSON ni en el repo.

| proveedor | archivo por defecto | formato |
| --- | --- | --- |
| `gemini` | `~/.pi/agent/pi-zov/gemini.key` | cruda o `GEMINI_API_KEY=...` |
| `openrouter` | `~/.pi/agent/pi-zov/openrouter.key` | cruda o `OPENROUTER_API_KEY=...` |
| `opencode-go` | `~/.pi/agent/auth.json` → `["opencode-go"].key` | la auth de pi |
| `elevenlabs` | `~/.pi/agent/pi-zov/elevenlabs.env` | cruda o `ELEVENLABS_API_KEY=...` |

Todos los archivos aceptan la key cruda **o** el formato `.env` (`NOMBRE=valor`) — el patrón es el
nombre de la variable de arriba. `phrase.keyFile` y `elevenlabs.keyFile` permiten override por archivo.

## Proveedores (adapters)

`composePhrase(kind, context, cfg)` devuelve la frase o `undefined`. Todo lo demás es igual para
cualquier provider. Los tres adapters existentes:

- **gemini** — `POST https://generativelanguage.googleapis.com/v1beta/models/<model>:generateContent`
  con header `x-goog-api-key`; pide `responseMimeType: application/json`; `reasoning` se mapea a
  `thinkingConfig.thinkingLevel`: `low` → `low`, `minimal`/`off` → `minimal` (Gemini 3.x no tiene
  "off"; `phrase.thinkingLevel` legacy lo pisa si se define). `model` típico: `gemini-3.1-flash-lite`
  (el `3.5-flash-lite` tuvo rachas de 503 "high demand").
- **openrouter** — `POST https://openrouter.ai/api/v1/chat/completions`, Bearer + `X-Title`,
  `reasoning: { effort }` (`off` → `none`, `minimal`, `low`).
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
(malysh, zayka, ladno, nu; insultos y expresiones varias), que escriba UNA frase de ≤12 palabras
para decir en voz alta con lo esencial de **su última respuesta** (en primera persona, tono
protector, sin markdown) y que devuelva `{"frase":"..."}`. Se puede reemplazar sin tocar código con
`phrase.systemPrompt` en el JSON o `PI_ZOV_PHRASE_SYSTEM_PROMPT`. El prompt del usuario le pasa el
evento y el contexto (último texto del assistant o el error de la herramienta, máx.
`maxContextChars`).

## Log de diagnóstico

`~/.pi/agent/pi-zov.log` (append, una línea por evento con fecha ISO; `PI_ZOV_LOG=off` lo
apaga). Escriben `session_start` (config), `agent_start`, `message_end`, `tool_result`, y todo el
camino del aviso: `dynamic skip ...`, `phrase request/ok/error` (ms y frase), `tts ok/error` (ms y
WAV), `dynamic TOTAL timeout` y `notify kind=... source=dynamic|fixed sound=...`. Es la primera
parada si algo no suena. Ojo: el log guarda las frases generadas en texto plano y crece sin
rotación; apagalo con `PI_ZOV_LOG=off` o borralo cuando quieras (es sólo diagnóstico).

## Caché y sidecars

`elevenlabs.cacheDir` (default `~/.pi/agent/pi-zov/cache`): un WAV por hash SHA-256 de
`voiceId + modelId + outputFormat + voiceSettings + texto`. Frase repetida = misma ruta, no se
vuelve a pedir. Cambiar la voz, el modelo o los ajustes = WAV nuevo. Cada WAV nuevo deja además
`<hash>.txt` con la frase y `<hash>.json` con `{text, voiceId, modelId, outputFormat,
voiceSettings, createdAt}` (best-effort), así el texto queda asociado al audio aunque limpies el
log. El WAV en sí va sin etiquetas: PCM 16-bit mono a la frecuencia de `outputFormat`.

## Privacidad

- Con `phrase.enabled` prendido, el texto que se manda al proveedor del LLM es el **último
  mensaje del assistant** o el **error de la herramienta** (hasta `maxContextChars` caracteres,
  default 1200) más la instrucción; la frase resultante se manda a ElevenLabs para el TTS.
  Si no querés que eso salga de tu máquina: `phrase.enabled: false` (o `PI_ZOV_PHRASE_ENABLED=false`)
  y quedan los WAV fijos.
- El log (frase y tiempos) y los sidecars `.txt`/`.json` del caché guardan la frase en disco local, en
  claro; borralos cuando quieras.
- `phrase.events` sólo acepta `idle`/`error`: `question` y `permission` suenan su WAV fijo y no
  mandan nada a ningún lado.

## Pruebas

- `npm test` — tests de parseo/validación de config (`test/config.test.mjs`, `node --test`, sin
  deps externas; Node 22.18+ ejecuta el `.ts` directo).
- En vivo: `/notify status`, `/notify test idle|error` (fuerza frase + WAV) y `/notify off|on`;
  el log muestra cada paso.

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
- `sounds/` — WAV bundleados de la base (upstream).
- `test/config.test.mjs` — tests sin dependencias (`npm test`).
- `CHANGELOG.md` — cambios por versión.

## Créditos y licencia

MIT. `pi-zov` nace como fork de [`@d3vv3/pi-notify`](https://github.com/d3vv3/pi-notify) 0.1.1
(su código base MIT; los sounds bundleados vienen de `@mohak34/opencode-notifier`, © 2025 Mohak S).
Sobre esa base, la casa agregó: timeout configurable, audio en paralelo al toast, aviso por
`tool_result isError`, frase dinámica multi-proveedor, voz ElevenLabs con caché, overrides por
entorno y log. Hecho por Vika y Andréy (2026). El `LICENSE` conserva el aviso de copyright original.
