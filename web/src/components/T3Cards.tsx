// T3 Code's link, move and feedback cards, a card for any newer request, and the timeline markers
// T3 shows between messages. Every answer goes through T3 Code's own RPC; what only T3 Code's
// native UI can do (minting a pairing code on another machine, linking from the move card) opens there.
import { useEffect, useId, useRef, useState } from "react";
import clsx from "clsx";
import { ArrowRightLeft, Bell, Check, CircleHelp, ExternalLink, GitFork, Link2, MessageSquare, MessageSquarePlus, Minus, MonitorUp, Shrink, X } from "lucide-react";
import { CardHeader, CardShell, ResponseFeedback, useRequestResponse } from "./Cards";
import { Pill } from "./ui";
import {
  acceptHandoffRequest, answerFeedbackRequest, answerLinkRequest, botReferenceKey, declineHandoffRequest, selectThread,
  t3ThreadHref, threadHandoffOptions, threadPeerLinks, useApp,
} from "../store";
import { threadKey, threadTarget } from "../lib/t3";
import {
  ACCESS_LABEL, LINK_ACCESS, askedHere, cardState, feedbackCardPreview, feedbackConversationHint, feedbackFields, feedbackTraceLines,
  feedbackTraceSummary, handoffProgress, handoffSelectable, handoffTarget, humanizeType, linkDefaultAccess, linkDestination,
  linkInitialMachine, usableLinks, type CardState, type HandoffOption, type LinkAccess, type PeerLink,
} from "../lib/t3Cards";
import type { Entry, TimelineIcon } from "../lib/transcript";
import type { Bot, TurnItem } from "../lib/types";

type CardProps = { entry: Extract<Entry, { kind: "card" }>; threadId: string };

/** T3's request cards, keyed so an answered or replaced card never keeps another's typed state. */
export function RequestCard({ entry, threadId }: CardProps) {
  const key = `${threadId}:${entry.item.id}`;
  switch (entry.item.type) {
    case "link_request": return <LinkRequestCard key={key} entry={entry} threadId={threadId} />;
    case "handoff_request": return <HandoffRequestCard key={key} entry={entry} threadId={threadId} />;
    case "feedback_request": return <FeedbackRequestCard key={key} entry={entry} threadId={threadId} />;
    default: return <UnknownRequestCard key={key} entry={entry} threadId={threadId} />;
  }
}

const here = (item: TurnItem, threadId: string) => askedHere(item, threadTarget(threadId).threadId);

/** "Open in T3 Code" for what only T3 Code's own UI can do. */
function OpenInT3({ threadId, children = "Open in T3 Code", className }: { threadId: string; children?: React.ReactNode; className?: string }) {
  const href = useApp(() => t3ThreadHref(threadId));
  if (!href) return null;
  return <a href={href} target="_blank" rel="noopener noreferrer" className={clsx("inline-flex min-h-8 items-center gap-1 text-[12.5px] text-muted underline hover:text-fg", className)}>
    {children}<ExternalLink size={12} aria-hidden="true" />
  </a>;
}

/** An answered card, or one waiting in the thread that asked: one quiet line, as T3 Code shows it. */
function AnsweredRow({ item, icon, title, state, children }: { item: TurnItem; icon: React.ReactNode; title: string; state: Exclude<CardState, { kind: "pending" }>; children?: React.ReactNode }) {
  const Icon = state.kind === "elsewhere" ? null : state.outcome === "done" ? Check : state.outcome === "failed" ? X : Minus;
  return <div data-card-type={item.type} data-card-state={state.kind === "elsewhere" ? "elsewhere" : state.outcome} className="fade-up my-1 flex w-full max-w-[560px] min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-[14px] bg-card px-3.5 py-2 text-[13px] [overflow-wrap:anywhere]">
    <span className="shrink-0 text-muted" aria-hidden="true">{Icon ? <Icon size={14} /> : icon}</span>
    <span className="min-w-0 flex-1"><span className="font-medium">{title}</span><span className={clsx("text-muted", state.kind === "answered" && state.outcome === "failed" && "text-danger")}> · {state.label}</span></span>
    {children}
  </div>;
}

const STATUS_WAITING = "Waiting for you";

// ---------- link ----------

function LinkRequestCard({ entry, threadId }: CardProps) {
  const { item } = entry;
  const state = cardState(item, here(item, threadId));
  const named = typeof item.url === "string" && item.url.trim() ? linkDestination(item.url) : null;
  const title = named ? `Link ${named}` : "Link a machine";
  if (state.kind !== "pending") return <AnsweredRow item={item} icon={<Link2 size={14} />} title={title} state={state} />;
  return <PendingLinkRequest item={item} threadId={threadId} title={title} />;
}

function PendingLinkRequest({ item, threadId, title }: { item: TurnItem; threadId: string; title: string }) {
  const response = useRequestResponse(true);
  const [links, setLinks] = useState<PeerLink[] | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const [manual, setManual] = useState(false);
  const [address, setAddress] = useState(typeof item.url === "string" ? item.url : "");
  const [access, setAccess] = useState<LinkAccess>(() => linkDefaultAccess(item));
  const [hasCode, setHasCode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The pairing code stays in the input, never in React state, and is cleared once sent.
  const code = useRef<HTMLInputElement>(null);
  const formId = useId();
  useEffect(() => {
    let live = true;
    threadPeerLinks(threadId).then((list) => { if (live) setLinks(usableLinks(list)); }, () => { if (live) setLinks([]); });
    return () => { live = false; };
  }, [threadId]);
  // An address the agent named is a new link; T3 checks it answers as the machine it says.
  const fixedUrl = typeof item.url === "string" && item.url.trim() ? item.url.trim() : null;
  const existing = fixedUrl ? [] : links ?? [];
  const selected = choice ?? linkInitialMachine(item, existing);
  const picked = existing.find((link) => link.environmentId === selected) ?? null;
  const newLink = manual || existing.length === 0 || !!fixedUrl;
  const send = (answer: Parameters<typeof answerLinkRequest>[2]) => {
    setError(null);
    return response.send(async () => {
      try { await answerLinkRequest(threadId, item.id, answer); }
      catch (cause) { setError(cause instanceof Error ? cause.message : "Could not answer the request. Try again."); throw cause; }
    }, () => { if (code.current) code.current.value = ""; setHasCode(false); });
  };
  const link = () => {
    const pairingCode = code.current?.value ?? "";
    if (!address.trim() || !pairingCode.trim()) return;
    void send({ type: "link", url: address, access, pairingCode });
  };
  return (
    <CardShell>
      <div data-card-type={item.type} data-card-state="pending">
        <CardHeader icon={<Link2 size={14} />} title={title} status={STATUS_WAITING} />
        <div className="flex flex-col gap-2.5 rounded-[13px] bg-card-inner px-3.5 py-3 [overflow-wrap:anywhere]">
          {typeof item.reason === "string" && item.reason.trim() && <p className="text-[13.5px]">{item.reason}</p>}
          <p className="text-[12.5px] text-muted">Agents here can then launch, message and wait on threads there. Revoke it in that machine's Sharing &amp; access.</p>
          {(typeof item.hint === "string" && item.hint.trim()) || item.requestedAccess ? (
            <div className="flex flex-wrap gap-1.5 text-[12px] text-muted">
              {typeof item.hint === "string" && item.hint.trim() && <span className="rounded-full bg-active px-2 py-0.5">Asked for “{item.hint.trim()}”</span>}
              {typeof item.requestedAccess === "string" && item.requestedAccess in ACCESS_LABEL && <span className="rounded-full bg-active px-2 py-0.5">Suggests {ACCESS_LABEL[item.requestedAccess as LinkAccess]}</span>}
            </div>
          ) : null}
          {links === null && !fixedUrl && <p className="text-[12.5px] text-muted">Checking linked machines…</p>}
          {!newLink && (
            <fieldset className="flex flex-col gap-1.5" disabled={response.disabled}>
              <legend className="mb-1 text-[12.5px] text-muted">Already linked here</legend>
              {existing.map((machine) => (
                <label key={machine.environmentId} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-[10px] bg-card px-2.5 text-[13.5px]">
                  <input type="radio" name={`${formId}-machine`} checked={selected === machine.environmentId} onChange={() => setChoice(machine.environmentId)} />
                  <span className="min-w-0 flex-1 truncate">{machine.label}</span>
                  {machine.access && machine.access in ACCESS_LABEL && <span className="shrink-0 text-[12px] text-muted">{ACCESS_LABEL[machine.access as LinkAccess]}</span>}
                </label>
              ))}
              <button type="button" onClick={() => setManual(true)} className="self-start text-[12.5px] text-muted underline hover:text-fg">Link another machine instead</button>
            </fieldset>
          )}
          {newLink && links !== null && (
            <form id={formId} onSubmit={(event) => { event.preventDefault(); link(); }} className="flex flex-col gap-2">
              <label className="flex min-w-0 flex-col gap-1 text-[12.5px] text-muted">Address of the other machine
                <input value={address} onChange={(event) => setAddress(event.target.value)} readOnly={!!fixedUrl} disabled={response.disabled} inputMode="url" autoComplete="off" spellCheck={false}
                  placeholder="https://my-machine.example:3773" className="h-9 min-w-0 rounded-[10px] bg-card px-2.5 text-[13.5px] text-fg outline-none placeholder:text-faint" />
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-[12.5px] text-muted">What agents here may do there
                <select value={access} onChange={(event) => setAccess(event.target.value as LinkAccess)} disabled={response.disabled} className="h-9 min-w-0 rounded-[10px] bg-card px-2 text-[13.5px] text-fg">
                  {LINK_ACCESS.map((level) => <option key={level} value={level}>{ACCESS_LABEL[level]}</option>)}
                </select>
              </label>
              <label className="flex min-w-0 flex-col gap-1 text-[12.5px] text-muted">Pairing code from that machine
                <input ref={code} type="password" autoComplete="off" spellCheck={false} disabled={response.disabled} onChange={(event) => setHasCode(event.target.value.trim().length > 0)}
                  placeholder="Run t3 pair there, or open its Connections settings" className="h-9 min-w-0 rounded-[10px] bg-card px-2.5 text-[13.5px] text-fg outline-none placeholder:text-faint" />
              </label>
              {existing.length > 0 && <button type="button" onClick={() => { setManual(false); setHasCode(false); }} className="self-start text-[12.5px] text-muted underline hover:text-fg">Use a machine already linked</button>}
            </form>
          )}
        </div>
        {error && <p role="alert" className="px-2.5 pt-2 text-[12.5px] text-danger">{error}</p>}
        <div className="flex flex-wrap items-center gap-2 px-1.5 pt-2 pb-1">
          {newLink
            ? <Pill type="submit" form={formId} disabled={response.disabled || (links === null && !fixedUrl) || !address.trim() || !hasCode}>Link</Pill>
            : <Pill onClick={() => picked && void send({ type: "use-existing", environmentId: picked.environmentId })} disabled={response.disabled || !picked}>{picked ? `Use ${picked.label}` : "Choose a machine"}</Pill>}
          <OpenInT3 threadId={threadId} className="px-1.5">Link in T3 Code</OpenInT3>
          <Pill variant="ghost" className="ml-auto" disabled={response.disabled} onClick={() => void send({ type: "decline" })}>Decline</Pill>
        </div>
        {!error && <ResponseFeedback pending state={response.state} />}
      </div>
    </CardShell>
  );
}

// ---------- handoff ----------

function HandoffRequestCard({ entry, threadId }: CardProps) {
  const { item } = entry;
  const state = cardState(item, here(item, threadId));
  const shell = useApp((s) => s.threads[threadId]);
  const progress = state.kind === "answered" && state.outcome === "done" ? handoffProgress(shell) : null;
  if (state.kind !== "pending") {
    const moved = progress?.state === "departed" && progress.threadId ? `/api/thread-link?environmentId=${encodeURIComponent(progress.environmentId)}&threadId=${encodeURIComponent(progress.threadId)}` : null;
    return <AnsweredRow item={item} icon={<MonitorUp size={14} />} title="Move this thread" state={state}>
      {progress && <span data-handoff-state={progress.state} className={clsx("w-full pl-[22px] text-[12.5px]", progress.state === "failed" ? "text-danger" : "text-muted")}>
        {progress.label}{progress.error ? `: ${progress.error}` : ""}
        {moved && <> · <a className="underline hover:text-fg" href={moved}>Open it there</a></>}
      </span>}
    </AnsweredRow>;
  }
  return <PendingHandoffRequest item={item} threadId={threadId} />;
}

function PendingHandoffRequest({ item, threadId }: { item: TurnItem; threadId: string }) {
  const response = useRequestResponse(true);
  const [options, setOptions] = useState<HandoffOption[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [project, setProject] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    threadHandoffOptions(threadId).then((list) => { if (live) setOptions(list); }, () => { if (live) { setOptions([]); setLoadError(true); } });
    return () => { live = false; };
  }, [threadId]);
  const list = options ?? [];
  const target = handoffTarget(list, picked ?? item.environmentId);
  // The agent's project holds only on the machine it suggested; elsewhere T3 may need one picked.
  const suggested = target?.environmentId === item.environmentId && typeof item.projectId === "string" ? item.projectId : null;
  const needsProject = !suggested && target?.projectSelectionRequired === true;
  const projectId = suggested ?? (needsProject ? project || null : target?.projectId ?? null);
  const run = (action: () => Promise<void>) => {
    setError(null);
    return response.send(async () => {
      try { await action(); }
      catch (cause) { setError(cause instanceof Error && cause.message ? cause.message : "The thread could not be moved."); throw cause; }
    });
  };
  const move = () => target && (!needsProject || projectId) && void run(() => acceptHandoffRequest(threadId, item.id, target.environmentId, projectId));
  return (
    <CardShell>
      <div data-card-type={item.type} data-card-state="pending">
        <CardHeader icon={<MonitorUp size={14} />} title="Move this thread to another machine?" status={STATUS_WAITING} />
        <div className="flex flex-col gap-2.5 rounded-[13px] bg-card-inner px-3.5 py-3 [overflow-wrap:anywhere]">
          <p className="text-[12.5px] text-muted">It moves with its conversation and its code, uncommitted changes included. This copy becomes read-only.</p>
          {typeof item.continuationPrompt === "string" && item.continuationPrompt.trim() && <p className="text-[13px]"><span className="text-muted">Then it continues with: </span>{item.continuationPrompt.trim()}</p>}
          <label className="flex min-w-0 flex-col gap-1 text-[12.5px] text-muted">Machine to continue on
            <select value={target?.environmentId ?? ""} disabled={response.disabled || options === null || list.length === 0} onChange={(event) => { setPicked(event.target.value || null); setProject(""); }}
              className="h-9 min-w-0 rounded-[10px] bg-card px-2 text-[13.5px] text-fg">
              <option value="">{options === null ? "Asking linked machines…" : list.length ? "Choose a machine" : "No linked machine can take it"}</option>
              {list.map((option) => <option key={option.environmentId} value={option.environmentId} disabled={!handoffSelectable(option)}>
                {handoffSelectable(option) ? option.label : `${option.label}: ${option.reason}`}
              </option>)}
            </select>
          </label>
          {needsProject && (
            <label className="flex min-w-0 flex-col gap-1 text-[12.5px] text-muted">Project there
              <select value={project} disabled={response.disabled} onChange={(event) => setProject(event.target.value)} className="h-9 min-w-0 rounded-[10px] bg-card px-2 text-[13.5px] text-fg">
                <option value="">Choose a project</option>
                {(target?.projectChoices ?? []).map((choice) => <option key={choice.id} value={choice.id}>{choice.title}</option>)}
              </select>
            </label>
          )}
          {options !== null && list.length === 0 && <p className="text-[12.5px] text-muted">{loadError ? "Couldn't ask which machines can take it." : "Link a machine first."} T3 Code can link one and move the thread in one step.</p>}
        </div>
        {error && <p role="alert" className="px-2.5 pt-2 text-[12.5px] text-danger">{error}</p>}
        <div className="flex flex-wrap items-center gap-2 px-1.5 pt-2 pb-1">
          <Pill onClick={move} disabled={response.disabled || !target || (needsProject && !projectId)}>Move</Pill>
          <OpenInT3 threadId={threadId} className="px-1.5" />
          <Pill variant="ghost" className="ml-auto" disabled={response.disabled} onClick={() => void run(() => declineHandoffRequest(threadId, item.id))}>Not now</Pill>
        </div>
        {!error && <ResponseFeedback pending state={response.state} />}
      </div>
    </CardShell>
  );
}

// ---------- feedback ----------

function FeedbackRequestCard({ entry, threadId }: CardProps) {
  const { item } = entry;
  const state = cardState(item, here(item, threadId));
  if (state.kind !== "pending") return <AnsweredRow item={item} icon={<MessageSquare size={14} />} title="Feedback report" state={state} />;
  return <PendingFeedbackRequest item={item} threadId={threadId} />;
}

function PendingFeedbackRequest({ item, threadId }: { item: TurnItem; threadId: string }) {
  const response = useRequestResponse(true);
  const [includeConversation, setIncludeConversation] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = feedbackCardPreview(item, includeConversation);
  const hint = feedbackConversationHint(item);
  const answer = (reply: "send" | "decline") => {
    setError(null);
    return response.send(async () => {
      try { await answerFeedbackRequest(threadId, item.id, reply, includeConversation); }
      catch (cause) { setError(cause instanceof Error && cause.message ? cause.message : "Could not send your answer. Try again."); throw cause; }
    });
  };
  return (
    <CardShell>
      <section data-card-type={item.type} data-card-state="pending" aria-label="Feedback report">
        <CardHeader icon={<MessageSquare size={14} />} title="Send this report to the T3 team?" status={STATUS_WAITING} />
        <div className="flex flex-col gap-2.5 rounded-[13px] bg-card-inner px-3.5 py-3 [overflow-wrap:anywhere]">
          <p className="text-[12.5px] text-muted">This is everything that leaves your machine. Nothing is sent unless you press Send.</p>
          {hint && (
            <label className="flex min-w-0 items-center justify-between gap-3">
              <span className="flex min-w-0 flex-col"><span className="text-[13.5px]">Include the conversation</span><span className="text-[12px] text-muted">{hint}</span></span>
              <input type="checkbox" className="size-4 shrink-0" checked={includeConversation} disabled={response.disabled} onChange={(event) => setIncludeConversation(event.target.checked)} />
            </label>
          )}
          {preview ? (
            <>
              <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
                {feedbackFields(preview).map((field) => <div key={field.label} className="contents"><dt className="text-muted">{field.label}</dt><dd className="min-w-0">{field.value}</dd></div>)}
              </dl>
              {preview.trace && (
                <details className="min-w-0 text-[12px]">
                  <summary className="cursor-pointer text-muted hover:text-fg">{feedbackTraceSummary(preview.trace)}</summary>
                  <ol className="mt-2 flex max-h-72 min-w-0 flex-col gap-1 overflow-y-auto font-mono">
                    {feedbackTraceLines(preview.trace).map((line) => <li key={line.key} className="min-w-0"><span className="text-muted">{line.line}</span>
                      {line.text !== undefined && <p className="mt-0.5 mb-1 whitespace-pre-wrap">{line.text}</p>}</li>)}
                  </ol>
                </details>
              )}
            </>
          ) : <p className="text-[13px] text-muted">This report can't be shown here. Review it in T3 Code.</p>}
        </div>
        {error && <p role="alert" className="px-2.5 pt-2 text-[12.5px] text-danger">{error}</p>}
        <div className="flex flex-wrap items-center gap-2 px-1.5 pt-2 pb-1">
          <Pill onClick={() => void answer("send")} disabled={response.disabled || !preview}>Send</Pill>
          {!preview && <OpenInT3 threadId={threadId} className="px-1.5" />}
          <Pill variant="ghost" className="ml-auto" disabled={response.disabled} onClick={() => void answer("decline")}>Don't send</Pill>
        </div>
        {!error && <ResponseFeedback pending state={response.state} />}
      </section>
    </CardShell>
  );
}

// ---------- newer requests ----------

const firstText = (item: TurnItem, keys: string[]) => keys.map((key) => item[key]).find((value): value is string => typeof value === "string" && value.trim().length > 0)?.trim();

/** A request newer than this client: what it asks, and where to answer it. Never invisible. */
function UnknownRequestCard({ entry, threadId }: CardProps) {
  const { item } = entry;
  const state = cardState(item, here(item, threadId));
  const title = firstText(item, ["title", "label"]) ?? humanizeType(item.type);
  if (state.kind !== "pending") return <AnsweredRow item={item} icon={<CircleHelp size={14} />} title={title} state={state} />;
  const detail = firstText(item, ["reason", "prompt", "message", "summary", "description"]);
  return (
    <CardShell>
      <div data-card-type={item.type} data-card-state="pending">
        <CardHeader icon={<CircleHelp size={14} />} title={title} status={STATUS_WAITING} />
        <div className="rounded-[13px] bg-card-inner px-3.5 py-3 text-[13px] [overflow-wrap:anywhere]">
          {detail && <p className="mb-1.5 text-[13.5px]">{detail}</p>}
          <p className="text-muted">This kind of request needs T3 Code to answer. Update Threebot, or answer it in T3 Code.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 px-1.5 pt-2 pb-1"><OpenInT3 threadId={threadId} className="px-1.5" /></div>
      </div>
    </CardShell>
  );
}

// ---------- timeline ----------

const TIMELINE_ICON: Record<TimelineIcon, React.ReactNode> = {
  thread: <MessageSquarePlus size={13} />,
  fork: <GitFork size={13} />,
  handoff: <ArrowRightLeft size={13} />,
  compaction: <Shrink size={13} />,
  notice: <Bell size={12} />,
};

/** T3's dividers between messages: a thread an agent created, a fork, a context handoff, a compaction, a notice. */
export function TimelineLine({ entry, bot, threadId }: { entry: Extract<Entry, { kind: "timeline" }>; bot: Bot; threadId: string }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const long = !!entry.detail && (entry.detail.length > 90 || entry.detail.includes("\n"));
  const target = entry.open ? threadKey({ threadId: entry.open.threadId, environmentId: threadTarget(threadId).environmentId }) : null;
  return (
    <div data-timeline={entry.icon} className={clsx("fade-up flex min-w-0 flex-col items-center px-2 py-2 text-[13px] text-muted", entry.tone === "danger" && "text-danger")}>
      <div className="flex max-w-full min-w-0 flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 text-center">
        <span className="shrink-0 opacity-80" aria-hidden="true">{TIMELINE_ICON[entry.icon]}</span>
        <span className="min-w-0 [overflow-wrap:anywhere]">{entry.text}</span>
        {entry.strong && <span className="min-w-0 text-fg [overflow-wrap:anywhere]">· {entry.strong}</span>}
        {entry.detail && !long && <span className="min-w-0 [overflow-wrap:anywhere]">· {entry.detail}{entry.truncated && " (shortened; the full text is in T3 Code)"}</span>}
        {long && <button type="button" aria-expanded={open} aria-controls={detailId} onClick={() => setOpen((value) => !value)} className="underline hover:text-fg">{open ? "Hide details" : "Details"}</button>}
        {entry.open && target && <a className="md-link shrink-0" href={`?bot=${encodeURIComponent(botReferenceKey(bot))}&thread=${encodeURIComponent(entry.open.threadId)}${threadTarget(threadId).environmentId ? `&environment=${encodeURIComponent(threadTarget(threadId).environmentId!)}` : ""}`} onClick={(event) => {
          if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) { event.preventDefault(); selectThread(bot, target); }
        }}>{entry.open.label}</a>}
      </div>
      {long && open && <div id={detailId} className="mt-1.5 w-full max-w-[560px] min-w-0 rounded-[14px] bg-card px-3.5 py-2.5 text-left text-[12.5px] whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
        {entry.detail}{entry.truncated && <span className="mt-1 block text-muted">Shortened. The full text is in T3 Code.</span>}
      </div>}
    </div>
  );
}

const STATUS_WORD: Record<string, string> = { pending: "Waiting", waiting: "Waiting", running: "Working", completed: "Done", failed: "Failed", cancelled: "Cancelled", interrupted: "Stopped" };

/** An item kind newer than this client, shown as what it is instead of nothing. */
export function UnknownItemLine({ entry, threadId }: { entry: Extract<Entry, { kind: "unknown" }>; threadId: string }) {
  const { item } = entry;
  const title = firstText(item, ["title", "summary", "label", "message"]) ?? humanizeType(item.type);
  return (
    <div data-unknown-item={item.type} className="fade-up flex min-w-0 flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 px-2 py-2 text-center text-[13px] text-muted">
      <CircleHelp size={12} aria-hidden="true" className="shrink-0 opacity-80" />
      <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
      {STATUS_WORD[item.status] && <span>· {STATUS_WORD[item.status]}</span>}
      <OpenInT3 threadId={threadId} className="min-h-0">Details in T3 Code</OpenInT3>
    </div>
  );
}
