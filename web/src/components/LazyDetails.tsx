import { lazy, Suspense, type ComponentProps } from "react";
import { useApp } from "../store";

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
const Details = lazy(() => loadDetails().then((module) => ({ default: module.Details })));

/** An empty column at the saved width holds the layout still until the details arrive. */
function DetailsPlaceholder() {
  const width = useApp((s) => s.detailsWidth);
  return <aside className="bot-details flex h-full shrink-0 flex-col border-l border-line bg-details" style={{ width }} aria-label="Conversation details" aria-busy="true" />;
}

export function LazyDetails(props: ComponentProps<typeof Details>) {
  return <Suspense fallback={<DetailsPlaceholder />}><Details {...props} /></Suspense>;
}
