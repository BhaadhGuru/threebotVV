import { useEffect, useState } from "react";
import clsx from "clsx";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { botReferenceKey, selectThread } from "../store";
import { timeAgo } from "../lib/projects";
import { threadTarget } from "../lib/t3";
import { WORK_DAY, type WorkRow } from "../lib/workOverview";
import { Avatar } from "./Avatar";
import { useWorkRows } from "./useWorkOverview";
import { PendingThreadCards } from "./RunControls";

const groups = [
  { id: "needs", label: "Needs you" },
  { id: "working", label: "Working" },
  { id: "done", label: "Done" },
] as const;

function elapsed(at: string, now: number) {
  const minutes = Math.max(0, Math.floor((now - Date.parse(at)) / 60_000));
  if (!Number.isFinite(minutes)) return null;
  if (minutes === 0) return "<1m";
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

function WorkItem({ row, now }: { row: WorkRow; now: number }) {
  const { bot, id, title, status, at } = row;
  const target = threadTarget(id);
  const route = new URLSearchParams({ bot: botReferenceKey(bot), thread: target.threadId });
  if (target.environmentId) route.set("environment", target.environmentId);
  const threadLink = `/api/thread-link?environmentId=${encodeURIComponent(target.environmentId ?? "")}&threadId=${encodeURIComponent(target.threadId)}`;
  const href = row.inApp ? `?${route}` : threadLink;
  const detail = row.group === "working" && at ? elapsed(at, now) : row.group === "done" ? timeAgo(row.at, now) : null;
  return <li className="min-w-0 border-b border-line last:border-b-0">
    <a href={href} target={row.inApp ? undefined : "_blank"} rel={row.inApp ? undefined : "noreferrer"} className="flex min-h-14 min-w-0 items-center gap-2.5 rounded-xl px-2.5 py-2 hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent" onClick={(event) => {
      if (row.inApp && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        selectThread(bot, id);
      }
    }}>
      <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={32} />
      <span className="min-w-0 flex-1">
        <span className="block break-words text-[14px] leading-5">{title}</span>
        <span className="block truncate text-[12.5px] leading-[18px] text-muted">{bot.name}</span>
      </span>
      <span className="flex shrink-0 flex-col items-end text-[12px]">
        <span className={clsx(status === "Needs you" ? "text-attention" : status === "Failed" ? "text-danger" : status === "Completed" ? "text-success" : "text-muted")}>{status}</span>
        {detail && <time dateTime={at ?? undefined} className="tabular-nums text-muted">{detail}</time>}
      </span>
      <ChevronRight size={15} aria-hidden="true" className="shrink-0 text-muted" />
    </a>
    {row.group === "needs" && (row.request.kind === "inline"
      ? <PendingThreadCards bot={bot} threadId={id} requestId={row.request.id} />
      : <a className="mx-3 mb-2 inline-flex min-h-10 items-center text-[13px] text-accent underline" target="_blank" rel="noreferrer"
          href={`${threadLink}&handoff=t3`}>Respond in T3 Code</a>)}
  </li>;
}

export function WorkPage({ onBack }: { onBack?: () => void }) {
  const rows = useWorkRows();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);
  const visible = rows.filter((row) => row.group !== "done" || Date.parse(row.at) >= now - WORK_DAY);
  return <div className="flex min-w-0 flex-1 flex-col">
    <header className="flex shrink-0 items-center gap-2 border-b border-line px-3 py-2 sm:px-6">
      {onBack && <button className="grid size-10 place-items-center rounded-full hover:bg-hover" aria-label="Back" onClick={onBack}><ArrowLeft size={20} aria-hidden="true" /></button>}
      <h1 className="text-[20px] font-medium">Work</h1>
    </header>
    <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 pt-4 pb-8 sm:px-6 sm:pt-6">
      <div className="mx-auto flex max-w-[720px] flex-col gap-5">
        {!visible.length && <p className="text-[13.5px] text-muted">No work to show.</p>}
        {groups.map(({ id, label }) => {
          const items = visible.filter((row) => row.group === id);
          if (!items.length) return null;
          return <section key={id} aria-labelledby={`work-${id}`}>
            <h2 id={`work-${id}`} className="mb-2 px-1 text-[13.5px] font-medium">{label}</h2>
            <ul className="rounded-2xl border border-line bg-card p-1">
              {items.map((row) => <WorkItem key={row.id} row={row} now={now} />)}
            </ul>
          </section>;
        })}
      </div>
    </div>
  </div>;
}
