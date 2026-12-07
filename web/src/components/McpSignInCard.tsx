import { useEffect, useState } from "react";
import { KeyRound } from "lucide-react";
import { Pill } from "./ui";
import { optionalView } from "./optionalView";
import { toast } from "../store";
import { onMcpChange, signedInSince, type McpSignInNotice } from "../lib/mcp";

// The card shows in a conversation; the sign-in flow behind it loads with Settings' MCP code on first use.
const McpSignInDialog = optionalView(() => import("./McpServers").then((module) => module.McpSignInDialog));

/** The chat line for T3's notice: the server and a Sign in button. */
export function McpSignInCard({ notice }: { notice: McpSignInNotice }) {
  const [open, setOpen] = useState(false);
  const [signedIn, setSignedIn] = useState(() => signedInSince(notice));
  useEffect(() => onMcpChange(() => setSignedIn(signedInSince(notice))), [notice]);
  return <div className="my-2 flex w-full max-w-[560px] items-center gap-3 rounded-2xl bg-card px-3.5 py-3">
    <KeyRound size={16} className={`shrink-0 ${signedIn ? "text-muted" : "text-attention"}`} />
    <span className="min-w-0 flex-1 text-[13px]"><span className="font-medium">{notice.server}</span> {signedIn ? "is signed in" : "needs a sign-in before the Bot can use it"}</span>
    {!signedIn && <Pill onClick={() => setOpen(true)}>Sign in</Pill>}
    {open && <McpSignInDialog notice={notice} onClose={() => setOpen(false)} onFail={() => { toast("Sign-in needs a connection. Try again when you're back online."); setOpen(false); }} />}
  </div>;
}
