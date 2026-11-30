import { useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { botReferenceKey, loadThreadFamily, selectThread, useApp } from "../store";
import { botThreadRows, t3AppLink, type BotThreadRow } from "../lib/botThreads";
import { timeAgo } from "../lib/projects";
import type { Bot } from "../lib/types";

const LONG_PRESS_MS = 500;
const TONE = { running: "text-accent", waiting: "text-attention", done: "text-success", failed: "text-danger", stopped: "text-muted" } as const;
const LABEL = { running: "Running", waiting: "Waiting", done: "Done", failed: "Failed", stopped: "Stopped" } as const;

/** Threads the Bot's main conversation opened and not yet settled. Tap opens T3; long-press or right-click opens it here. */
export function BotThreadsCard({ bot }: { bot: Bot }) {
  const main = bot.mainThreadId;
  const threads = useApp((s) => s.threads);
  const data = useApp((s) => (main ? s.threadData[main] : undefined));
  const local = useApp((s) => s.machines?.find((machine) => machine.local)?.environmentId);
  // Idle subagent children only reach the store through the family read.
  useEffect(() => { if (main) void loadThreadFamily(main); }, [main]);
  const rows = useMemo(() => botThreadRows(bot, threads, Object.values(data?.items ?? {}), data?.subagents), [bot, threads, data?.items, data?.subagents]);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!rows.length) return;
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [rows.length > 0]);
  if (!rows.length) return null;
  const coarse = window.matchMedia("(pointer: coarse)").matches;
  return <section aria-label="Threads this Bot opened" className="bot-threads my-3 w-full max-w-[560px] self-start rounded-2xl bg-card p-1">
    <h3 className="px-2.5 pt-2 pb-1 text-[12.5px] text-muted">Threads this Bot opened</h3>
    {rows.map((row) => {
      const environmentId = row.environmentId ?? local;
      return <BotThreadLink key={row.key} bot={bot} row={row} now={now} href={environmentId ? t3AppLink(environmentId, row.threadId, coarse) : `?bot=${encodeURIComponent(botReferenceKey(bot))}&thread=${encodeURIComponent(row.threadId)}`} />;
    })}
  </section>;
}

function BotThreadLink({ bot, row, now, href }: { bot: Bot; row: BotThreadRow; now: number; href: string }) {
  const timer = useRef<number | undefined>(undefined);
  const opened = useRef(false);
  const openHere = () => { opened.current = true; selectThread(bot, row.key); };
  const cancel = () => window.clearTimeout(timer.current);
  const time = row.at ? row.status === "running" ? timeAgo(row.at, now).replace(/ ago$/, "") : timeAgo(row.at, now) : "";
  return <a
    href={href} target={href.startsWith("https:") ? "_blank" : undefined} rel="noreferrer"
    title={`Open ${row.title} in T3 Code. Long-press or right-click to open it here.`}
    data-thread-id={row.threadId} data-bot-thread-status={row.status}
    className="flex min-h-11 w-full min-w-0 select-none items-center gap-2.5 rounded-[12px] px-2.5 py-1.5 text-left [-webkit-touch-callout:none] hover:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    // iOS fires no contextmenu on long-press, so touch gets its own timer; Android and desktop use contextmenu.
    onPointerDown={(e) => { opened.current = false; if (e.pointerType !== "mouse") timer.current = window.setTimeout(openHere, LONG_PRESS_MS); }}
    onPointerUp={cancel} onPointerCancel={cancel} onPointerLeave={cancel}
    onContextMenu={(e) => { e.preventDefault(); cancel(); if (!opened.current) openHere(); }}
    onClick={(e) => { if (opened.current) { e.preventDefault(); opened.current = false; } }}
  >
    <span aria-hidden="true" className={clsx("size-2 shrink-0 rounded-full bg-current", TONE[row.status], row.status === "running" && "motion-safe:animate-pulse")} />
    <span className="min-w-0 flex-1 truncate text-[14px] leading-5">{row.title}</span>
    <span className={clsx("shrink-0 text-[12px] tabular-nums", TONE[row.status])}><span className="sr-only">{LABEL[row.status]} </span>{time}</span>
  </a>;
}
