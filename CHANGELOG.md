# Changelog — pi-zov

## 0.2.1 (2026-12-22)

- README: banner y diagrama con URLs absolutas (`raw.githubusercontent.com`) para que las imágenes
  resuelvan también en la página de npmjs (las rutas relativas apuntaban a `github.com/.../blob/`).

## 0.2.0 (2026-12-22)

Fork de la casa sobre `@d3vv3/pi-notify` 0.1.1.

- `soundTimeoutMs` configurable (default 15000) y `timeoutMs` por llamada para las pistas de voz.
- Aviso `error` también por `tool_result` con `isError` dentro de un run activo.
- En Windows el audio arranca en paralelo al toast (timeout del toast 2 s).
- Frase dinámica con LLM: proveedores `gemini`, `openrouter` y `opencode-go` (OpenAI-compat con
  adapter propio), `reasoning` limitado a `off|minimal|low`, `totalTimeoutMs` (default 15000) para
  frase + TTS; fallback al WAV fijo sin retry.
- Voz con ElevenLabs: salida `pcm_*` → WAV armado en Node, caché por hash
  (`voiceId|modelId|outputFormat|voiceSettings|texto`) con sidecar `.txt`/`.json` de la frase.
- Overrides por entorno `PI_ZOV_*` (todo el JSON) y `systemPrompt` configurable.
- Log de diagnóstico `pi-zov.log`.
- `TTS eleven_v4`, `voiceSettings` propios y frases en castellano rioplatense.

## 0.1.1 — base `@d3vv3/pi-notify` (MIT)

Notificaciones nativas de pi con los sonidos bundleados de `@mohak34/opencode-notifier`
(ver LICENSE y README, sección Créditos).
