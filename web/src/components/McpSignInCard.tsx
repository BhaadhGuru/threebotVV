import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { Pill } from "./ui";
import { McpServerIcon, useMcpIcons } from "./McpServerIcon";
import { optionalView } from "./optionalView";
import { toast } from "../store";
import { onMcpChange, signedInSince, type McpSignInNotice } from "../lib/mcp";

// The card shows in a conversation; the sign-in flow behind it loads with Settings' MCP code on first use.
const McpSignInDialog = optionalView(() => import("./McpServers").then((module) => module.McpSignInDialog));

/** The chat line for T3's notice: the server, with its icon, and a Sign in button. */
export function McpSignInCard({ notice }: { notice: McpSignInNotice }) {
  const [open, setOpen] = useState(false);
  const [signedIn, setSignedIn] = useState(() => signedInSince(notice));
  useEffect(() => onMcpChange(() => setSignedIn(signedInSince(notice))), [notice]);
  const icon = useMcpIcons()[notice.server];
  return <div data-mcp-sign-in={notice.server} className="my-2 flex w-full max-w-[560px] items-center gap-3 rounded-2xl bg-card px-3.5 py-3">
    <McpServerIcon icon={icon} dimmed={signedIn} />
    <span className="min-w-0 flex-1 text-[13px]"><span className="font-medium">{notice.server}</span> {signedIn ? "is signed in" : <span className="text-attention">needs a sign-in before the Bot can use it</span>}</span>
    {signedIn ? <Check size={15} aria-hidden className="shrink-0 text-success" /> : <Pill onClick={() => setOpen(true)}>Sign in</Pill>}
    {open && <McpSignInDialog notice={notice} icon={icon} onClose={() => setOpen(false)} onFail={() => { toast("Sign-in needs a connection. Try again when you're back online."); setOpen(false); }} />}
  </div>;
}
