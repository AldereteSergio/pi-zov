import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ElevenLabsConfig } from "./config.js";

const DEFAULT_ENV_FILE = join(homedir(), ".vika", "elevenlabs.env");

/** Envuelve PCM crudo (s16le mono) en un WAV para que lo reproduzca SoundPlayer. */
export function pcmToWav(pcm: Buffer, sampleRate: number): Buffer {
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + pcm.length, 4);
    header.write("WAVE", 8);
    header.write("fmt ", 12);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20); // PCM
    header.writeUInt16LE(1, 22); // mono
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36);
    header.writeUInt32LE(pcm.length, 40);
    return Buffer.concat([header, pcm]);
}

async function apiKey(cfg: ElevenLabsConfig): Promise<string> {
    const env = process.env.ELEVENLABS_API_KEY?.trim();
    if (env) return env;
    const file = cfg.keyFile || DEFAULT_ENV_FILE;
    const text = await readFile(file, "utf8");
    const match = /^\s*ELEVENLABS_API_KEY\s*=\s*(.+?)\s*$/m.exec(text);
    if (!match) throw new Error(`ELEVENLABS_API_KEY not found in ${file}`);
    return match[1].replace(/^["']|["']$/g, "").trim();
}

function cacheKey(text: string, cfg: ElevenLabsConfig): string {
    return createHash("sha256")
        .update([cfg.voiceId, cfg.modelId, cfg.outputFormat, JSON.stringify(cfg.voiceSettings ?? null), text].join("\0"))
        .digest("hex")
        .slice(0, 24);
}

/**
 * Sintetiza `text` con ElevenLabs y devuelve la ruta de un WAV cacheado por hash
 * (texto + voz + modelo + formato + ajustes). Sin reintentos: quien llama cae al fallback.
 */
export async function synthesize(text: string, cfg: ElevenLabsConfig): Promise<string> {
    const match = /^pcm_(\d+)$/.exec(cfg.outputFormat);
    if (!match) throw new Error("elevenlabs.outputFormat must be pcm_<sampleRate>");
    const sampleRate = Number(match[1]);
    const file = join(cfg.cacheDir, `${cacheKey(text, cfg)}.wav`);
    if (existsSync(file)) return file;

    const key = await apiKey(cfg);
    const body: Record<string, unknown> = { text, model_id: cfg.modelId };
    if (cfg.voiceSettings) body.voice_settings = cfg.voiceSettings;
    const response = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(cfg.voiceId)}?output_format=${cfg.outputFormat}`,
        {
            method: "POST",
            headers: { "xi-api-key": key, "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(cfg.timeoutMs),
        },
    );
    if (!response.ok) throw new Error(`ElevenLabs HTTP ${response.status}`);
    const pcm = Buffer.from(await response.arrayBuffer());
    if (pcm.length < 1000) throw new Error("ElevenLabs devolvió audio vacío");
    await mkdir(cfg.cacheDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, pcmToWav(pcm, sampleRate));
    await rename(tmp, file);
    return file;
}
