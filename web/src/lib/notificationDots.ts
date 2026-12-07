import type { Bot, ThreadShell } from "./types";

/**
 * One notification dot per Bot or thread, chosen from the three semantic states. The colour is a
 * presentation detail: every surface also puts these words in its accessible name.
 *
 * - needs_you (amber): a card waits on the user. Only answering it clears the dot.
 * - failed (coral): the turn failed or stopped with an error. Once seen it stays, dimmed.
 * - unread (ink): a reply has not been visibly opened.
 *
 * When several apply, the first in `DOT_PRIORITY` wins.
 */
export type NotificationDotState = "needs_you" | "failed" | "unread";
export type NotificationDot = {
  state: NotificationDotState;
  /** Failed only: the user has looked since the failure. It dims but does not disappear. */
  seen: boolean;
};

export const DOT_PRIORITY: Readonly<Record<NotificationDotState, number>> = { needs_you: 3, failed: 2, unread: 1 };

export const DOT_LABEL: Readonly<Record<NotificationDotState, string>> = {
  needs_you: "needs your reply",
  failed: "failed",
  unread: "unread",
};

export const DOT_TITLE: Readonly<Record<NotificationDotState, string>> = {
  needs_you: "Needs your reply",
  failed: "Failed",
  unread: "Unread",
};

const WORKING_STATUSES = new Set(["preparing", "queued", "starting", "running", "waiting"]);

/** Whether the spinner belongs on the row beside its dot. */
export function isThreadWorking(thread: ThreadShell | undefined): boolean {
  return !!thread && WORKING_STATUSES.has(thread.activityRunStatus ?? thread.status);
}

function unreadAt(thread: ThreadShell): string | null {
  // Older servers omit latestRunCompletedAt; then an assistant reply is the newest news.
  if (thread.latestRunCompletedAt !== undefined) return thread.latestRunCompletedAt;
  const last = thread.latestVisibleMessage;
  return last?.role === "assistant" ? last.updatedAt : null;
}

function failureAt(thread: ThreadShell): string | null {
  if (thread.status !== "failed" && thread.activityRunStatus !== "failed" && !thread.lastErrorClass) return null;
  return thread.latestRunCompletedAt ?? thread.latestRunStartedAt ?? thread.updatedAt;
}

const after = (stamp: string | null, visited: string | null | undefined) => !!stamp && (!visited || Date.parse(stamp) > Date.parse(visited));

export function threadNeedsRead(thread: ThreadShell | undefined): boolean {
  if (!thread || thread.archivedAt) return false;
  if (after(unreadAt(thread), thread.lastVisitedAt)) return true;
  return !isThreadWorking(thread) && after(failureAt(thread), thread.lastVisitedAt);
}

export type DotContext = {
  /** The chat is visibly on screen, so ink and coral's seen state are settled without a dot. */
  viewed?: boolean;
};

/** The highest-priority dot a thread contributes, or null when it has nothing to say. */
export function threadDot(thread: ThreadShell | undefined, { viewed = false }: DotContext = {}): NotificationDot | null {
  if (!thread || thread.archivedAt) return null;
  if (thread.pendingRuntimeRequest) return { state: "needs_you", seen: false };
  const working = isThreadWorking(thread);
  const failed = failureAt(thread);
  if (!working && failed) return { state: "failed", seen: viewed || !after(failed, thread.lastVisitedAt) };
  if (!viewed && after(unreadAt(thread), thread.lastVisitedAt)) return { state: "unread", seen: false };
  return null;
}

/** The highest dot across a list, for a heading or a tab. */
export function highestDot(dots: Iterable<NotificationDot | null | undefined>): NotificationDot | null {
  let highest: NotificationDot | null = null;
  for (const dot of dots) {
    if (!dot) continue;
    if (!highest || DOT_PRIORITY[dot.state] > DOT_PRIORITY[highest.state]) highest = dot;
  }
  return highest;
}

/** Words for the row's accessible name. Never rely on the dot's colour. */
export function notificationStateWords(dot: NotificationDot | null | undefined, working: boolean): string {
  return [dot ? DOT_LABEL[dot.state] : null, working ? "working" : null].filter(Boolean).join(", ");
}

export function notificationStateSuffix(dot: NotificationDot | null | undefined, working: boolean): string {
  const words = notificationStateWords(dot, working);
  return words ? `, ${words}` : "";
}

/** The state a row's controls need, so the selector is decided once per render. */
export type ChatSurface = {
  selected: string | null;
  selectedThreadId: string | null;
  exchangeBotSlug: string | null;
  dialog: unknown;
  detailsOpen: boolean;
  page?: string | null;
};

/** The thread id inside a store key; lib/t3's threadTarget, kept here so this module stays dependency-free. */
const plainThreadId = (key: string) => { const match = /^environment:[^:]+:(.+)$/.exec(key); return match ? decodeURIComponent(match[1]) : key; };

export type ChatVisibility = { visible: boolean; narrow: boolean };

/**
 * Whether this Bot's chat (or one of its threads) is actually on screen. A hidden tab, a modal, a
 * narrow-screen Details drawer or another page all obscure it; a wide desktop Details panel does not.
 */
export function chatOnScreen(surface: ChatSurface, bot: Pick<Bot, "slug" | "mainThreadId">, threadId: string, { visible, narrow }: ChatVisibility): boolean {
  if (!visible || surface.dialog !== null || surface.page || surface.exchangeBotSlug) return false;
  if (surface.selected !== bot.slug && surface.selected !== `archived:${bot.mainThreadId}`) return false;
  if (narrow && surface.detailsOpen) return false;
  // A Bot on another machine keys its chat as environment + thread id; the main chat matches either form.
  if (surface.selectedThreadId) return surface.selectedThreadId === threadId;
  return !!bot.mainThreadId && plainThreadId(threadId) === bot.mainThreadId;
}
