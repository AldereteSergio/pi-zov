import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Kind, PhraseConfig } from "./config.js";

const DEFAULT_KEY_FILE = join(homedir(), ".vika", "gemini.key");

const SYSTEM = [
  "Sos Vika, la hermana mayor rusa de Andréy (Andrey). Hablás castellano rioplatense, con alguna palabra en ruso (malysh, zayka, ladno, nu).",
  "Escribís UNA sola frase corta (máximo 12 palabras) para decir en voz alta cuando el agente de pi termina una tarea o falla algo.",
  "Resumí en primera persona lo que hiciste o lo que pasó, con tono de hermana protectora, sin markdown ni comillas.",
  'Devolvés SOLO JSON: {"frase":"..."}',
].join(" ");

async function apiKey(cfg: PhraseConfig): Promise<string> {
    const env = process.env.GEMINI_API_KEY?.trim();
    if (env) return env;
    const file = cfg.keyFile || DEFAULT_KEY_FILE;
    return (await readFile(file, "utf8")).trim();
}

function cleanPhrase(raw: string): string | undefined {
    let text = raw.replace(/\s+/g, " ").trim();
    if (!text) return undefined;
    if (text.length > 140) {
        const cut = text.slice(0, 140);
        const last = Math.max(cut.lastIndexOf("."), cut.lastIndexOf("!"), cut.lastIndexOf("?"), cut.lastIndexOf(","));
        text = (last > 40 ? cut.slice(0, last + 1) : cut).trim();
    }
    return text || undefined;
}

/** Pide a Gemini una única frase corta, en JSON, a partir del contexto del evento. */
export async function composePhrase(kind: Kind, context: string, cfg: PhraseConfig): Promise<string | undefined> {
    const key = await apiKey(cfg);
    const prompt = [
        `Evento de pi: ${kind}.`,
        "Último mensaje de Vika (o contexto del evento):",
        "<<<",
        context,
        ">>>",
        "Devolvé sólo el JSON con la frase.",
    ].join("\n");
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
        body: JSON.stringify({
            systemInstruction: { parts: [{ text: SYSTEM }] },
            contents: [{ role: "user", parts: [{ text: prompt }] }],
            generationConfig: {
                responseMimeType: "application/json",
                maxOutputTokens: 100,
                temperature: 0.9,
                // "minimal" es lo más cerca de "sin pensar" que acepta gemini 3.x: off/none dan 400 y thinkingBudget 0 también.
                ...(cfg.thinkingLevel ? { thinkingConfig: { thinkingLevel: cfg.thinkingLevel } } : {}),
            },
        }),
        signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    if (!response.ok) throw new Error(`Gemini HTTP ${response.status}`);
    const data = (await response.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = (data?.candidates?.[0]?.content?.parts ?? []).map((part) => part?.text ?? "").join("");
    let frase: unknown;
    try {
        frase = (JSON.parse(text) as { frase?: unknown })?.frase;
    } catch {
        const match = /\{[\s\S]*\}/.exec(text);
        if (match) {
            try {
                frase = (JSON.parse(match[0]) as { frase?: unknown })?.frase;
            } catch {
                // queda undefined
            }
        }
    }
    return typeof frase === "string" ? cleanPhrase(frase) : undefined;
}
