// An MCP server's icon: the image data URL T3 Code (or Threebot's gateway) found for it, on a white tile like
// every site logo here, so a dark mark stays visible in a dark theme. Anything that isn't an image data URL,
// or doesn't load, shows a plain glyph instead: a globe for a URL server, a terminal for a command.
import { useEffect, useState } from "react";
import { Globe, SquareTerminal } from "lucide-react";
import { loadMcpIcons, onMcpChange, onMcpIconsStale, safeMcpIcon } from "../lib/mcp";

export function McpServerIcon({ icon, command = false, size = 28, dimmed = false }: { icon?: string | null; command?: boolean; size?: number; dimmed?: boolean }) {
  const src = safeMcpIcon(icon);
  const [broken, setBroken] = useState<string | null>(null);
  const logo = src && broken !== src ? src : undefined;
  const Glyph = command ? SquareTerminal : Globe;
  return <span data-mcp-icon={logo ? "image" : command ? "command" : "url"} aria-hidden
    className={`grid shrink-0 place-items-center overflow-hidden rounded-lg ring-1 ring-line ${logo ? "bg-white" : "bg-card-inner text-muted"} ${dimmed ? "opacity-55" : ""}`}
    style={{ width: size, height: size }}>
    {logo
      ? <img src={logo} alt="" decoding="async" draggable={false} className="object-contain" style={{ width: Math.round(size * 0.68), height: Math.round(size * 0.68) }} onError={() => setBroken(logo)} />
      : <Glyph size={Math.round(size * 0.5)} strokeWidth={1.8} />}
  </span>;
}

/** Every MCP server's icon on a machine, by name; re-read after any MCP change. Empty until it answers. */
export function useMcpIcons(environmentId?: string): Record<string, string> {
  const [state, setState] = useState<{ key: string; icons: Record<string, string> }>({ key: "", icons: {} });
  const key = environmentId ?? "local";
  useEffect(() => {
    // Only the latest read is shown: an older one that answers late never puts back icons from before a change.
    let live = true, latest = 0;
    const load = () => { const read = ++latest; void loadMcpIcons(environmentId).then((icons) => { if (live && read === latest) setState({ key, icons }); }); };
    load();
    const stop = onMcpChange(load);
    const stopStale = onMcpIconsStale((machine) => { if (machine === key) load(); });
    return () => { live = false; stop(); stopStale(); };
  }, [environmentId, key]);
  // One machine's icons never show under another's servers while the next ones load.
  return state.key === key ? state.icons : {};
}
