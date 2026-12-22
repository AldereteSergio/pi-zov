import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Kind, PhraseConfig } from "./config.js";

const GEMINI_KEY_FILE = join(homedir(), ".pi", "agent", "pi-zov", "gemini.key");
const OPENROUTER_KEY_FILE = join(homedir(), ".pi", "agent", "pi-zov", "openrouter.key");
const PI_AUTH_FILE = join(homedir(), ".pi", "agent", "auth.json");

const USER_AGENT = "pi-zov/0.2";
/** Sesión estable por proceso para el enrutado de OpenCode Go (header x-opencode-session). */
const OPENCODE_SESSION = randomUUID();

const KEY_VARS: Record<PhraseConfig["provider"], string> = {
    gemini: "GEMINI_API_KEY",
    openrouter: "OPENROUTER_API_KEY",
    "opencode-go": "OPENCODE_API_KEY",
};

export const DEFAULT_SYSTEM = [
    "Vas a actuar como la hermana mayor rusa del usuario. Hablás castellano rioplatense y usás palabras en ruso, tanto insultos como expresiones de alegría, de fastidio o de afecto (malysh, zayka, ladno, nu).",
    "Escribís UNA sola frase corta (máximo 12 palabras) para decir en voz alta cuando el agente de pi termina una tarea o falla algo: resumí lo esencial de tu última respuesta, lo que le dijiste al usuario.",
    "Hablá en primera persona, con tono de hermana protectora, sin markdown ni comillas.",
    'Devolvés SOLO JSON: {"frase":"..."}',
].join(" ");

/** La instrucción (system prompt) se puede reemplazar con phrase.systemPrompt o PI_ZOV_PHRASE_SYSTEM_PROMPT. */
function systemPrompt(cfg: PhraseConfig): string {
    return cfg.systemPrompt?.trim() || DEFAULT_SYSTEM;
}

async function readKeyFromFile(varName: string, file: string): Promise<string | undefined> {
    try {
        const text = (await readFile(file, "utf8")).trim();
        if (!text) return undefined;
        const m = new RegExp(`^\\s*${varName}\\s*=\\s*(.+?)\\s*$`, "m").exec(text);
        const value = (m ? m[1] : text).replace(/^["']|["']$/g, "").trim();
        return value || undefined;
    } catch {
        return undefined;
    }
}

async function apiKey(cfg: PhraseConfig): Promise<string> {
    const envVar = KEY_VARS[cfg.provider];
    const env = process.env[envVar]?.trim();
    if (env) return env;
    if (cfg.provider === "opencode-go") {
        if (cfg.keyFile) {
            const fromFile = await readKeyFromFile(envVar, cfg.keyFile);
            if (fromFile) return fromFile;
        }
        // La key de OpenCode Go vive en la auth de pi (~/.pi/agent/auth.json).
        try {
            const auth = JSON.parse(await readFile(PI_AUTH_FILE, "utf8")) as Record<string, { key?: string }>;
            const key = auth["opencode-go"]?.key?.trim();
            if (key) return key;
        } catch {
            // sigue y tira error claro
        }
        throw new Error("opencode-go API key not found (auth.json, OPENCODE_API_KEY or phrase.keyFile)");
    }
    const files = [cfg.keyFile, cfg.provider === "gemini" ? GEMINI_KEY_FILE : OPENROUTER_KEY_FILE].filter(Boolean) as string[];
    for (const file of files) {
        const key = await readKeyFromFile(envVar, file);
        if (key) return key;
    }
    throw new Error(`${cfg.provider} API key not found (${envVar} or ${files.join(", ")})`);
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

function extractPhrase(content: unknown): string | undefined {
    const text = Array.isArray(content)
        ? content.map((part) => (typeof part === "string" ? part : ((part as { text?: string })?.text ?? ""))).join("")
        : typeof content === "string"
          ? content
          : "";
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

function userPrompt(kind: Kind, context: string): string {
    return [
        `Evento de pi: ${kind}.`,
        "Última respuesta del agente (o contexto del evento):",
        "<<<",
        context,
        ">>>",
        "Devolvé sólo el JSON con la frase.",
    ].join("\n");
}

async function composeGemini(userText: string, cfg: PhraseConfig): Promise<string | undefined> {
    const key = await apiKey(cfg);
    // Gemini no tiene "off" en 3.5: lo más bajo es minimal.
    const thinkingLevel = cfg.thinkingLevel ?? (cfg.reasoning === "low" ? "low" : "minimal");
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model)}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key, "User-Agent": USER_AGENT },
        body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt(cfg) }] },
            contents: [{ role: "user", parts: [{ text: userText }] }],
            generationConfig: {
                responseMimeType: "application/json",
                maxOutputTokens: 200,
                temperature: 0.9,
                ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
            },
        }),
        signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    if (!response.ok) throw new Error(`Gemini HTTP ${response.status}`);
    const data = (await response.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const text = (data?.candidates?.[0]?.content?.parts ?? []).map((part) => part?.text ?? "").join("");
    return extractPhrase(text);
}

/** OpenRouter: compat OpenAI chat/completions; razonamiento vía `reasoning.effort` (off → "none"). */
async function composeOpenRouter(userText: string, cfg: PhraseConfig): Promise<string | undefined> {
    const key = await apiKey(cfg);
    const effort = cfg.reasoning === "off" ? "none" : cfg.reasoning;
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${key}`,
            "User-Agent": USER_AGENT,
            "X-Title": "pi-zov",
        },
        body: JSON.stringify({
            model: cfg.model,
            messages: [
                { role: "system", content: systemPrompt(cfg) },
                { role: "user", content: userText },
            ],
            temperature: 0.9,
            max_tokens: 512,
            reasoning: { effort },
        }),
        signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    if (!response.ok) throw new Error(`OpenRouter HTTP ${response.status}`);
    const data = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
    return extractPhrase(data?.choices?.[0]?.message?.content);
}

/** OpenCode Go: compat OpenAI chat/completions; header x-opencode-session; razón: thinking disabled o reasoning_effort. */
async function composeOpencodeGo(userText: string, cfg: PhraseConfig): Promise<string | undefined> {
    const key = await apiKey(cfg);
    const reasoning =
        cfg.reasoning === "off" ? { thinking: { type: "disabled" } } : { reasoning_effort: cfg.reasoning };
    const response = await fetch("https://opencode.ai/inference/go/openai/v1/chat/completions", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${key}`,
            "User-Agent": USER_AGENT,
            "x-opencode-session": OPENCODE_SESSION,
        },
        body: JSON.stringify({
            model: cfg.model,
            messages: [
                { role: "system", content: systemPrompt(cfg) },
                { role: "user", content: userText },
            ],
            temperature: 0.9,
            max_tokens: 512,
            ...reasoning,
        }),
        signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    if (!response.ok) throw new Error(`opencode-go HTTP ${response.status}`);
    const data = (await response.json()) as { choices?: { message?: { content?: unknown } }[] };
    return extractPhrase(data?.choices?.[0]?.message?.content);
}

/** Pide al proveedor configurado una única frase corta (JSON {"frase"}) desde el contexto del evento. */
export async function composePhrase(kind: Kind, context: string, cfg: PhraseConfig): Promise<string | undefined> {
    const userText = userPrompt(kind, context);
    switch (cfg.provider) {
        case "gemini":
            return composeGemini(userText, cfg);
        case "openrouter":
            return composeOpenRouter(userText, cfg);
        case "opencode-go":
            return composeOpencodeGo(userText, cfg);
        default:
            throw new Error(`Unknown phrase provider: ${String(cfg.provider)}`);
    }
}
