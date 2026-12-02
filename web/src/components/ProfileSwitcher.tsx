import { useEffect, useState } from "react";
import { Check, Plus, Settings2, UserRound } from "lucide-react";
import { api, type ProfileDirectory } from "../lib/api";
import { useApp } from "../store";
import { Menu, RoundButton } from "./ui";
import { ProfileIcon, ProfileManager, profileDestination, type ProfilePane } from "./ProfileManager";

const STARTUP_KEY = "threebot.profile-picker-on-startup";
function readStartup() {
  try { return window.localStorage.getItem(STARTUP_KEY) === "true"; } catch { return false; }
}

export function ProfileSwitcher() {
  const [directory, setDirectory] = useState<ProfileDirectory | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [pane, setPane] = useState<ProfilePane | null>(null);
  const [launch] = useState(() => new URL(window.location.href));
  const [startup, setStartup] = useState(() => readStartup());
  // Settings → Beta → User profiles: the default profile answers null while it's off, so ask again when it changes.
  const enabled = useApp(s => s.settings?.beta?.profiles === true);

  useEffect(() => {
    const request = new AbortController();
    void api.profiles(request.signal).then(result => {
      if (!result || !Array.isArray(result.entries)) { setDirectory(null); setPane(null); return; }
      setDirectory(result);
      if (result.current !== "personal") return;
      const url = new URL(location.href);
      const mode = launch.searchParams.get("profiles");
      if (mode === "manage" || mode === "add") setPane(mode);
      else if (mode !== "switch" && startup && !sessionStorage.getItem(STARTUP_KEY)
        && !launch.search && result.entries.filter(p => !p.archived).length > 1) setPane("pick");
      sessionStorage.setItem(STARTUP_KEY, "true");
      if (mode && url.searchParams.has("profiles")) {
        url.searchParams.delete("profiles");
        history.replaceState(history.state, "", url);
      }
    }).catch(() => {});
    return () => request.abort();
    // The startup option takes effect when a new browser tab opens the default profile.
  }, [enabled]);

  const current = directory?.entries.find(profile => profile.id === directory.current);
  if (!directory || !current) return null;
  const defaultProfile = directory.entries.find(profile => profile.id === "personal")!;
  const openManager = (mode: "manage" | "add") => {
    if (current.id === "personal") setPane(mode);
    else {
      const url = new URL(defaultProfile.url);
      url.searchParams.set("profiles", mode);
      location.assign(url);
    }
  };
  const toggleStartup = (value: boolean) => {
    setStartup(value);
    localStorage.setItem(STARTUP_KEY, String(value));
  };

  return <>
    <RoundButton title={`Profiles · ${current.name}`} aria-label={`Switch profile, current profile ${current.name}`}
      aria-haspopup="menu" aria-expanded={Boolean(menu)}
      className="shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      onClick={event => {
        const { left, bottom } = event.currentTarget.getBoundingClientRect();
        setMenu({ x: left, y: bottom + 5 });
        void api.profiles().then(next => {
          if (next && Array.isArray(next.entries)) setDirectory(next);
          else { setDirectory(null); setMenu(null); }
        }).catch(() => {});
      }}>
      <ProfileIcon profile={current} small />
    </RoundButton>
    {menu && <Menu {...menu} onClose={() => setMenu(null)} items={[
      ...directory.entries.filter(profile => !profile.archived).map(profile => ({
        label: profile.name,
        detail: profile.id === current.id ? "Current" : undefined,
        icon: profile.id === current.id ? <Check size={14} /> : <UserRound size={14} />,
        disabled: profile.id === current.id,
        onSelect: () => location.assign(profileDestination(profile)),
      })),
      "divider",
      { label: "Add profile", icon: <Plus size={14} />, onSelect: () => openManager("add") },
      { label: "Manage profiles", icon: <Settings2 size={14} />, onSelect: () => openManager("manage") },
    ]} />}
    {pane && <ProfileManager pane={pane} setPane={setPane} directory={directory} setDirectory={setDirectory} startup={startup} setStartup={toggleStartup} />}
  </>;
}
