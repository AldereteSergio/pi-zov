import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ElevenLabsConfig } from "./config.js";

const DEFAULT_ENV_FILE = join(homedir(), ".pi", "agent", "pi-zov", "elevenlabs.env");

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

/** Acepta la key cruda o una línea `ELEVENLABS_API_KEY=...` (formato .env). */
async function apiKey(cfg: ElevenLabsConfig): Promise<string> {
    const env = process.env.ELEVENLABS_API_KEY?.trim();
    if (env) return env;
    const file = cfg.keyFile || DEFAULT_ENV_FILE;
    const text = (await readFile(file, "utf8")).trim();
    if (!text) throw new Error(`ELEVENLABS_API_KEY not found in ${file}`);
    const match = /^\s*ELEVENLABS_API_KEY\s*=\s*(.+?)\s*$/m.exec(text);
    if (!match && (text.includes("=") || text.includes("\n"))) {
        throw new Error(`ELEVENLABS_API_KEY not found in ${file} (se esperaba la key cruda o una línea ELEVENLABS_API_KEY=...)`);
    }
    const value = (match ? match[1] : text).replace(/^["']|["']$/g, "").trim();
    if (!value) throw new Error(`ELEVENLABS_API_KEY not found in ${file}`);
    return value;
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
 * Junto al WAV deja sidecars `<hash>.txt` (la frase) y `<hash>.json` (frase + voz + modelo +
 * ajustes + fecha) para no perder el texto que corresponde a cada audio.
 */
export async function synthesize(text: string, cfg: ElevenLabsConfig): Promise<string> {
    const match = /^pcm_(\d+)$/.exec(cfg.outputFormat);
    if (!match) throw new Error("elevenlabs.outputFormat must be pcm_<sampleRate>");
    const sampleRate = Number(match[1]);
    const hash = cacheKey(text, cfg);
    const file = join(cfg.cacheDir, `${hash}.wav`);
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
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    await writeFile(tmp, pcmToWav(pcm, sampleRate));
    try {
        await rename(tmp, file);
    } catch (error) {
        await unlink(tmp).catch(() => {}); // el .tmp perdedor no queda huérfano
        // Otra síntesis del mismo texto ganó la carrera: el WAV ya está.
        if (!existsSync(file)) throw error;
    }
    try {
        await writeFile(join(cfg.cacheDir, `${hash}.txt`), `${text}\n`, "utf8");
        await writeFile(
            join(cfg.cacheDir, `${hash}.json`),
            `${JSON.stringify(
                {
                    text,
                    voiceId: cfg.voiceId,
                    modelId: cfg.modelId,
                    outputFormat: cfg.outputFormat,
                    voiceSettings: cfg.voiceSettings ?? null,
                    createdAt: new Date().toISOString(),
                },
                null,
                2,
            )}\n`,
            "utf8",
        );
    } catch {
        // los sidecars son best-effort: no rompen el aviso si fallan
    }
    return file;
}
