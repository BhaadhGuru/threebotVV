import type { ComponentProps } from "react";
import { setDetailsOpen, useApp } from "../store";
import { optionalView } from "./optionalView";
import type { Details as DetailsView } from "./Details";

// The details column carries settings, memory, routines, MCP and remote access: more than the chat
// itself. It loads beside the chat, or ahead of time when someone points at its toggle.
let loading: ReturnType<typeof load> | undefined;
const load = () => import("./Details");
function loadDetails() {
  loading ??= load().catch((error: unknown) => { loading = undefined; throw error; });
  return loading;
}
/** Starts loading the details column; safe to call often. A failure retries when it renders. */
export function preloadDetails() {
  loadDetails().catch(() => {});
}
const Details = optionalView(() => loadDetails().then((module) => module.Details));

/** An empty column at the saved width holds the layout still until the details arrive. */
function DetailsColumn({ failed = false }: { failed?: boolean }) {
  const width = useApp((s) => s.detailsWidth);
  return <aside className="bot-details flex h-full shrink-0 flex-col border-l border-line bg-details" style={{ width }} aria-label="Conversation details" aria-busy={!failed}>
    {failed && <div role="status" className="m-auto max-w-[240px] p-6 text-center text-[13px] text-muted">
      <p>Details need a connection the first time they open.</p>
      <button type="button" className="mt-3 rounded-full bg-active px-4 py-2 text-fg" onClick={() => setDetailsOpen(false)}>Hide details</button>
    </div>}
  </aside>;
}

export function LazyDetails(props: ComponentProps<typeof DetailsView>) {
  return <Details {...props} loading={<DetailsColumn />} failed={<DetailsColumn failed />} />;
}
