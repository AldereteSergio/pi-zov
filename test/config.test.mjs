import test from "node:test";
import assert from "node:assert/strict";
import { applyEnv, parseConfig } from "../src/config.ts";

const base = () => parseConfig({});

test("defaults: quotation genérica, modelo gemini 3.1 y events idle/error", () => {
  const c = base();
  assert.equal(c.phrase.provider, "gemini");
  assert.equal(c.phrase.model, "gemini-3.1-flash-lite");
  assert.equal(c.phrase.reasoning, "off");
  assert.equal(c.phrase.thinkingLevel, undefined);
  assert.deepEqual(c.phrase.events, ["idle", "error"]);
  assert.equal(c.phrase.totalTimeoutMs, 15000);
  assert.equal(c.soundTimeoutMs, 15000);
});

test("reasoning sólo off|minimal|low", () => {
  assert.equal(parseConfig({ phrase: { reasoning: "low" } }).phrase.reasoning, "low");
  assert.throws(() => parseConfig({ phrase: { reasoning: "high" } }), /off\|minimal\|low/);
});

test("events sólo idle|error", () => {
  assert.deepEqual(parseConfig({ phrase: { events: ["idle"] } }).phrase.events, ["idle"]);
  assert.throws(() => parseConfig({ phrase: { events: ["question"] } }), /idle\|error/);
});

test("applyEnv pisa el JSON y validación sigue estricta", () => {
  const env = { PI_ZOV_PHRASE_PROVIDER: "openrouter", PI_ZOV_PHRASE_MODEL: "qwen/qwen4-35b-a3b", PI_ZOV_PHRASE_REASONING: "minimal", PI_ZOV_TERMINAL: "WezTerm" };
  const c = parseConfig(applyEnv({ phrase: { enabled: true } }, env));
  assert.equal(c.phrase.provider, "openrouter");
  assert.equal(c.phrase.model, "qwen/qwen4-35b-a3b");
  assert.equal(c.phrase.reasoning, "minimal");
  assert.equal(c.terminal, "WezTerm");
  assert.throws(() => parseConfig(applyEnv({}, { PI_ZOV_PHRASE_REASONING: "high" })), /off\|minimal\|low/);
  assert.throws(() => parseConfig(applyEnv({}, { PI_ZOV_SOUND_TIMEOUT_MS: "abc" })), /must be a number/);
});

test("sounds por env admite false/off; ruta relativa se rechaza", () => {
  const c = parseConfig(applyEnv({}, { PI_ZOV_SOUNDS_IDLE: "off", PI_ZOV_SOUNDS_ERROR: "C:\\x\\error.wav" }));
  assert.equal(c.sounds.idle, false);
  assert.equal(c.sounds.error, "C:\\x\\error.wav");
  assert.throws(() => parseConfig({ sounds: { idle: "sonidos/idle.wav" } }), /absolute path/);
  assert.throws(() => parseConfig({ sounds: { idle: "idle.wav" } }), /absolute path/);
  assert.equal(parseConfig({ sounds: { idle: "Glass" } }).sounds.idle, "Glass"); // nombre de sonido (macOS)
});

test("elevenlabs: enabled=false no exige voiceId; enabled=true sí", () => {
  const c = parseConfig({ elevenlabs: { enabled: false } });
  assert.equal(c.elevenlabs.enabled, false);
  assert.throws(() => parseConfig({ elevenlabs: { enabled: true } }), /voiceId is required/);
  const ok = parseConfig({ elevenlabs: { voiceId: "abc" } });
  assert.equal(ok.elevenlabs.voiceId, "abc");
  assert.match(ok.elevenlabs.outputFormat, /^pcm_\d+$/);
});

test("elevenlabs por env con enabled=false no rompe", () => {
  const c = parseConfig(applyEnv({}, { PI_ZOV_ELEVENLABS_ENABLED: "false" }));
  assert.equal(c.elevenlabs.enabled, false);
});
