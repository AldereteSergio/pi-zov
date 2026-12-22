import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { basename } from "node:path";
import { configPath, isQuiet, loadConfig, parseConfig, type Config, type Kind } from "./config.js";
import { isFocused, sendDesktop, terminalApp } from "./backend.js";
import { composePhrase } from "./phrase.js";
import { synthesize } from "./tts.js";

/** Texto plano de un mensaje del assistant (ignora thinking y tool calls). */
function assistantText(message: unknown): string {
  if (!message || typeof message !== "object") return "";
  const m = message as { role?: string; content?: unknown };
  if (m.role !== "assistant" || !Array.isArray(m.content)) return "";
  return m.content
    .filter((p): p is { type: "text"; text: string } => Boolean(p) && (p as { type?: string }).type === "text" && typeof (p as { text?: unknown }).text === "string")
    .map((p) => p.text)
    .join("\n")
    .trim();
}

/** Texto plano del content de un tool_result. */
function toolResultText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((p): p is { type: "text"; text: string } => Boolean(p) && (p as { type?: string }).type === "text" && typeof (p as { text?: unknown }).text === "string")
    .map((p) => p.text)
    .join("\n")
    .replace(/\s+/g, " ")
    .trim();
}

interface Dependencies {
  load: () => Promise<Config>;
  send: (kind: Kind, config: Config, cwd: string) => Promise<void>;
  focused: (app: string | undefined) => Promise<boolean>;
  platform: NodeJS.Platform;
}

export function registerNotify(pi: ExtensionAPI, overrides: Partial<Dependencies> = {}): void {
  const deps: Dependencies = { load: loadConfig, send: sendDesktop, focused: isFocused, platform: process.platform, ...overrides };
  let config = parseConfig({});
  let outcome = "completed";
  let running = false;
  let stopped = false;
  const warnings = new Set<string>();
  const questionCalls = new Set<string>();
  const permissionRequests = new Set<string>();
  let sessionContext: ExtensionContext | undefined;
  let lastAssistantText: string | undefined;
  let lastToolError: { tool: string; message: string } | undefined;

  // The permission system can render its own UI rather than ctx.ui.confirm.
  pi.events.on("permissions:ui_prompt", (data: unknown) => {
    if (!sessionContext || !running || !data || typeof data !== "object") return;
    const requestId = (data as { requestId?: unknown }).requestId;
    if (typeof requestId !== "string" || permissionRequests.has(requestId)) return;
    permissionRequests.add(requestId);
    void notify("permission", sessionContext);
  });
  pi.events.on("permissions:decision", (data: unknown) => {
    if (!data || typeof data !== "object") return;
    const requestId = (data as { requestId?: unknown }).requestId;
    if (typeof requestId === "string") permissionRequests.delete(requestId);
  });

  function warn(ctx: ExtensionContext, message: string): void {
    if (warnings.has(message)) return;
    warnings.add(message);
    if (ctx.hasUI) ctx.ui.notify(`pi-notify: ${message}`, "warning");
    else console.warn(`pi-notify: ${message}`);
  }

  function voiceContext(kind: Kind): string | undefined {
    if (kind === "idle") return lastAssistantText;
    if (kind === "error") {
      if (lastToolError) return `La herramienta "${lastToolError.tool}" falló: ${lastToolError.message}`;
      return lastAssistantText;
    }
    return undefined;
  }

  /** Frase que Vika dijo + voz de ElevenLabs → ruta del WAV. undefined = usar el sonido fijo. */
  async function dynamicSound(kind: Kind): Promise<string | undefined> {
    const phrase = config.phrase;
    const elevenlabs = config.elevenlabs;
    if (!phrase.enabled || !elevenlabs?.enabled || !phrase.events.includes(kind)) return undefined;
    const context = voiceContext(kind);
    if (!context) return undefined;
    try {
      const text = await composePhrase(kind, context.slice(0, phrase.maxContextChars), phrase);
      if (!text) return undefined;
      return await synthesize(text, elevenlabs);
    } catch {
      return undefined; // sin retry: cae al sonido fijo
    }
  }

  async function notify(kind: Kind, ctx: ExtensionContext, force = false): Promise<void> {
    if (stopped || ctx.mode !== "tui") return;
    if (!force && (!config.enabled || isQuiet(config))) return;
    try {
      if (!force && kind !== "question" && kind !== "permission" && config.suppressWhenFocused && deps.platform === "darwin") {
        let focused = false;
        try { focused = await deps.focused(config.terminal ?? terminalApp()); }
        catch { warn(ctx, "Could not detect terminal focus; sending notifications anyway."); }
        if (focused) return;
      }
      const dynamic = await dynamicSound(kind);
      const sendConfig = dynamic ? { ...config, sounds: { ...config.sounds, [kind]: dynamic } } : config;
      if (!stopped) await deps.send(kind, sendConfig, ctx.cwd);
    } catch {
      warn(ctx, "Notification or audio playback failed. Check the platform requirements in README.md.");
    }
  }

  pi.on("session_start", async (_event, ctx) => {
    stopped = false;
    sessionContext = ctx;
    permissionRequests.clear();
    running = false;
    outcome = "completed";
    lastAssistantText = undefined;
    lastToolError = undefined;
    warnings.clear();
    questionCalls.clear();
    try { config = await deps.load(); }
    catch {
      config = parseConfig({ enabled: false });
      warn(ctx, `Invalid configuration at ${configPath()}; notifications disabled. Fix it and /reload.`);
    }
  });
  pi.on("agent_start", () => { running = true; outcome = "completed"; questionCalls.clear(); lastAssistantText = undefined; lastToolError = undefined; });
  pi.on("message_end", (event) => {
    const text = assistantText(event.message);
    if (text) lastAssistantText = text;
  });
  // This boundary carries the final run outcome; agent_end may precede retries.
  pi.on("agent_before_settle", (event) => { outcome = event.outcome; });
  pi.on("agent_settled", (event, ctx) => {
    const shouldNotify = running && !event.aborted && outcome !== "aborted";
    running = false;
    questionCalls.clear();
    permissionRequests.clear();
    if (shouldNotify) void notify(outcome === "error" ? "error" : "idle", ctx);
  });
  pi.on("tool_call", (event, ctx) => {
    if (!running || !/(?:^|__|[.:/])(?:ask_user_question|question)$/.test(event.toolName)) return;
    if (questionCalls.has(event.toolCallId)) return;
    questionCalls.add(event.toolCallId);
    void notify("question", ctx);
  });
  pi.on("tool_result", (event, ctx) => {
    questionCalls.delete(event.toolCallId);
    // Un tool que devuelve error (isError) avisa con el sonido de error, solo dentro de un run activo.
    if (event.isError) {
      lastToolError = { tool: (event as { toolName?: string }).toolName ?? "herramienta", message: toolResultText(event.content).slice(0, 300) };
      if (running) void notify("error", ctx);
    }
  });
  pi.on("ui_prompt_start", (event, ctx) => {
    // Only agent-related dialogs need attention alerts, not startup/reload UI.
    if (!running || permissionRequests.size > 0) return;
    // A question tool may also use ctx.ui; its tool_call already sent the alert.
    if (event.kind !== "confirm" && questionCalls.size > 0) return;
    void notify(event.kind === "confirm" ? "permission" : "question", ctx);
  });
  pi.on("session_shutdown", () => { stopped = true; running = false; questionCalls.clear(); permissionRequests.clear(); sessionContext = undefined; });

  pi.registerCommand("notify", {
    description: "Desktop notifications: status, on, off, test [idle|error|permission|question]",
    handler: async (args, ctx) => {
      const [action = "status", kind = "idle", ...rest] = args.trim().split(/\s+/).filter(Boolean);
      if (action === "on" || action === "off") {
        config.enabled = action === "on";
        ctx.ui.notify(`pi-notify ${config.enabled ? "enabled" : "disabled"} for this session`, "info");
      } else if (action === "status") {
        const voice = config.phrase.enabled && config.elevenlabs?.enabled ? ` · voz dinámica on (${config.phrase.model} → ${config.elevenlabs.modelId})` : "";
        ctx.ui.notify(`pi-notify: ${config.enabled ? "on" : "off"} · ${basename(ctx.cwd)} · config: ${configPath()}${voice}`, "info");
      } else if (action === "test" && ["idle", "error", "permission", "question"].includes(kind) && rest.length === 0) {
        await notify(kind as Kind, ctx, true);
      } else {
        ctx.ui.notify("Usage: /notify [status|on|off|test [idle|error|permission|question]]", "warning");
      }
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerNotify(pi);
}
