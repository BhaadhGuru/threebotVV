import { lazy, Suspense, useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import { Pill } from "./ui";
import { onMcpChange, signedInSince, type McpSignInNotice } from "../lib/mcp";

// The card shows in a conversation; the sign-in flow behind it loads with Settings' MCP code on first use.
const McpSignInDialog = lazy(() => import("./McpServers").then((module) => ({ default: module.McpSignInDialog })));

/** The chat line for T3's notice: the server and a Sign in button. */
export function McpSignInCard({ notice }: { notice: McpSignInNotice }) {
  const [open, setOpen] = useState(false);
  const [signedIn, setSignedIn] = useState(() => signedInSince(notice));
  useEffect(() => onMcpChange(() => setSignedIn(signedInSince(notice))), [notice]);
  return <div className="my-2 flex w-full max-w-[560px] items-center gap-3 rounded-2xl bg-card px-3.5 py-3">
    <KeyRound size={16} className={`shrink-0 ${signedIn ? "text-muted" : "text-attention"}`} />
    <span className="min-w-0 flex-1 text-[13px]"><span className="font-medium">{notice.server}</span> {signedIn ? "is signed in" : "needs a sign-in before the Bot can use it"}</span>
    {!signedIn && <Pill onClick={() => setOpen(true)}>Sign in</Pill>}
    {open && <Suspense fallback={null}><McpSignInDialog notice={notice} onClose={() => setOpen(false)} /></Suspense>}
  </div>;
}
