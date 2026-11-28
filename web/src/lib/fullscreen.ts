// Full screen hides the phone's status bar, which Chrome on Android tablets paints grey
// whatever the theme color. It's per device, and browsers only enter it on a tap or key.
const KEY = "bot.fullscreen";

export const fullscreenSupported = () => document.fullscreenEnabled === true && typeof document.documentElement.requestFullscreen === "function";

export function fullscreenWanted(): boolean {
  try { return localStorage.getItem(KEY) === "1"; } catch { return false; }
}

function enter() {
  if (document.fullscreenElement || !fullscreenSupported()) return;
  document.documentElement.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
}

/** Call from a click so the browser allows entering. */
export function setFullscreen(on: boolean) {
  try { if (on) localStorage.setItem(KEY, "1"); else localStorage.removeItem(KEY); } catch { /* Storage may be unavailable. */ }
  if (on) enter();
  else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

/** Enters on the first tap after launch, and again after the browser drops it (another app, Back, Esc). */
export function keepFullscreen() {
  const onTap = () => { if (fullscreenWanted()) enter(); };
  // The tap that switches it off also enters first, so leave once it lands.
  const onChange = () => { if (document.fullscreenElement === document.documentElement && !fullscreenWanted()) document.exitFullscreen().catch(() => {}); };
  document.addEventListener("click", onTap, true);
  document.addEventListener("fullscreenchange", onChange);
  return () => { document.removeEventListener("click", onTap, true); document.removeEventListener("fullscreenchange", onChange); };
}
