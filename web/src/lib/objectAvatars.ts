import { validateAvatar, type AvatarDefinition, type AvatarMood, type AvatarState as ObjectState } from "open-bot-avatar";
import { validateAvatar as validateLegacyAvatar, type AvatarMotion as LegacyMood } from "open-bot-avatar-legacy";
import gallery from "../../../server/object-avatars.json";
import type { AvatarState } from "./character";
import type { Bot } from "./types";

// Object looks from Open Bot Avatar. Definitions can come from agents, and the renderer writes
// them with innerHTML, so only validateAvatar's rebuilt output ever reaches it.
const PREFIX = "object:";
const checked = new WeakMap<object, AvatarDefinition | null>();
const legacy = new WeakSet<AvatarDefinition>();
export const isLegacyDefinition = (definition: AvatarDefinition) => legacy.has(definition);

function validateObject(value: unknown) {
  const result = validateAvatar(value);
  if (result.ok) return result;
  // Finer curve sampling can reject a drawing the first renderer accepted.
  const original = validateLegacyAvatar(value);
  if (!original.ok) return result;
  legacy.add(original.value);
  return original;
}

export const OBJECT_AVATARS = gallery as AvatarDefinition[];
const builtIn = new Map(OBJECT_AVATARS.map((definition) => [definition.id, definition]));

export const isObjectShape = (shape: string) => shape.startsWith(PREFIX);
export const objectShape = (id: string) => `${PREFIX}${id}`;

export function safeDefinition(value: unknown): AvatarDefinition | null {
  if (typeof value !== "object" || value === null) return null;
  if (!checked.has(value)) {
    const result = validateObject(value);
    checked.set(value, result.ok ? result.value : null);
  }
  return checked.get(value) ?? null;
}

type Owner = Pick<Bot, "shape" | "avatarDefinition">;
/** Gallery objects first, so a Bot's own file can't restyle another Bot's object. */
export function objectDefinition(shape: string, owners: Iterable<Owner>) {
  const id = shape.slice(PREFIX.length);
  const known = builtIn.get(id);
  if (known) return known;
  for (const owner of owners) {
    if (owner.shape !== shape) continue;
    const own = safeDefinition(owner.avatarDefinition);
    if (own?.id === id) return own;
  }
  return null;
}

/** Objects Bots have drawn for themselves, deduplicated, excluding the built-in gallery. */
export function sharedObjects(bots: Iterable<Owner>): AvatarDefinition[] {
  const found = new Map<string, AvatarDefinition>();
  for (const bot of bots) {
    if (!isObjectShape(bot.shape)) continue;
    const own = safeDefinition(bot.avatarDefinition);
    if (own && !builtIn.has(own.id) && !found.has(own.id) && bot.shape === objectShape(own.id)) found.set(own.id, own);
  }
  return [...found.values()];
}

/** Pasted JSON becomes a definition with its own id, or a sentence saying what's wrong. */
export function importDefinition(json: string): { ok: true; definition: AvatarDefinition } | { ok: false; error: string } {
  let parsed: unknown;
  try { parsed = JSON.parse(json); }
  catch { return { ok: false, error: "That isn't valid JSON." }; }
  const result = validateObject(parsed);
  if (!result.ok) return { ok: false, error: result.errors[0] };
  let hash = 0;
  for (const char of result.value.body.path) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return { ok: true, definition: { ...result.value, id: `own-${hash.toString(36)}` } };
}

const WORKING: AvatarState[] = ["searching", "working", "listening", "loading", "dictating", "writing", "sending", "receiving", "uploading", "spawning", "radar", "orbit", "progress"];
const HAPPY: AvatarState[] = ["happy", "excited", "celebrate", "proud", "laughing", "playful", "humming", "bouncing"];

/** The 0.2 compatibility renderer only has the original three moods. */
export function legacyObjectMood(state: AvatarState): LegacyMood {
  if (state === "thinking" || state === "waiting" || WORKING.includes(state)) return "thinking";
  return HAPPY.includes(state) ? "happy" : "idle";
}

export function objectLook(state: AvatarState): { state: ObjectState; mood: AvatarMood } {
  if (state === "thinking") return { state: "thinking", mood: "neutral" };
  if (state === "waiting" || state === "notifying") return { state: "waiting", mood: "neutral" };
  if (state === "failed" || state === "alerting") return { state: "blocked", mood: "neutral" };
  if (state === "happy" || state === "celebrate") return { state: "done", mood: "happy" };
  if (state === "waking" || WORKING.includes(state)) return { state: "working", mood: "neutral" };
  return { state: "idle", mood: HAPPY.includes(state) ? "happy" : "neutral" };
}

export function resolvedObjectColor(element: HTMLElement, value: string) {
  element.style.color = value;
  return getComputedStyle(element).color;
}

/**
 * Hex colors for a still avatar. Live canvases take CSS colors since Open Bot Avatar 0.2, but stills
 * go through renderAvatarSvg, which only accepts hex, so CSS colors (and the eye cut-out) resolve here.
 */
export function objectColors(element: HTMLElement, css: string, eye: string) {
  const resolve = (value: string, fallback: string) => {
    const parts = resolvedObjectColor(element, value).match(/\d+(?:\.\d+)?/g)?.slice(0, 3).map(Number);
    return parts?.length === 3 ? `#${parts.map((part) => Math.round(part).toString(16).padStart(2, "0")).join("")}` : fallback;
  };
  return { color: resolve(css, css), eyeColor: resolve(eye, "#151515") };
}
