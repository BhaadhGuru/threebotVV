import { useEffect, useRef } from "react";
import { select, selectThread, useApp } from "../store";
import { navigationFor, navigationUrl, viewBelow } from "../lib/navigation";
import { useEdgeSwipe } from "../lib/useEdgeSwipe";

/**
 * The phone's edge swipe for the app shell (lib/useEdgeSwipe.ts): from the left edge, Back from any
 * screen that isn't covered by a sheet or panel; on the Bot list, a swipe left returns to the chat
 * the list was reached from. Returns the ref for the shell element.
 */
export function useEdgeNavigation(narrow: boolean) {
  const shell = useRef<HTMLDivElement>(null);
  const route = useApp((s) => {
    const current = navigationFor(s, narrow);
    return `${current.view} ${navigationUrl(current, "")}`;
  });
  const view = route.slice(0, route.indexOf(" "));
  // The chat a return to the list came from, for the swipe that goes back to it.
  const left = useRef<{ slug: string; threadId: string | null } | null>(null);
  useEffect(() => useApp.subscribe((s, prev) => {
    if (prev.selected && !s.selected && !s.page) left.current = { slug: prev.selected, threadId: prev.selectedThreadId };
  }), []);
  const bots = useApp((s) => s.bots);
  const historical = useApp((s) => s.historicalBots);
  const resume = narrow && view === "list" && left.current && (bots[left.current.slug] || historical[left.current.slug]) ? left.current : null;
  useEdgeSwipe(shell, {
    route,
    // A chat, a thread or a page; a sheet, details panel or Bot exchange over it closes on its own terms.
    back: narrow && view !== "list" && view !== "overlay" && view !== "exchange" ? {
      underlay: () => viewBelow(history.state) === "list" ? "list" : "none",
      go: () => history.back(),
    } : null,
    forward: resume ? {
      go: () => {
        const { bots, historicalBots } = useApp.getState();
        const bot = bots[resume.slug];
        if (bot && resume.threadId) selectThread(bot, resume.threadId);
        else if (bot) select(bot.slug);
        // An archived Bot's conversation (`archived:<main thread>`), as history restores one.
        else if (historicalBots[resume.slug]) useApp.setState({ selected: resume.slug, selectedThreadId: resume.threadId, page: null, projectItemId: null, exchangeBotSlug: null });
      },
    } : null,
  });
  return shell;
}
