// Full screen hides the phone's status bar, which Chrome on Android tablets paints grey
// whatever the theme color. It's per device, and browsers only enter it on a tap or key.
const KEY = "bot.fullscreen";

export const fullscreenSupported = () => document.fullscreenEnabled === true && typeof document.documentElement.requestFullscreen === "function";

export function fullscreenWanted(): boolean {
  try { return localStorage.getItem(KEY) === "1"; } catch { return false; }
}

let entering = false;
function enter() {
  if (entering || document.fullscreenElement || !fullscreenSupported()) return;
  entering = true;
  document.documentElement.requestFullscreen({ navigationUI: "hide" }).catch(() => {}).finally(() => { entering = false; });
}

/** Call from a click so the browser allows entering. */
export function setFullscreen(on: boolean) {
  try { if (on) localStorage.setItem(KEY, "1"); else localStorage.removeItem(KEY); } catch { /* Storage may be unavailable. */ }
  if (on) enter();
  else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}

/** Enters on the first tap after launch, and again after the browser drops it (another app, Back, Esc). */
export function keepFullscreen() {
  // Entering uses up the tap's user activation. Check in the next task, after the tap's own handlers and
  // default action (a file chooser, a new tab, a popup, a copy), and skip a tap that already used it.
  // Capture sees taps the app stops from propagating; synthetic clicks (input.click()) are the app's own.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onTap = (event: MouseEvent) => {
    if (event.isTrusted === false || timer !== undefined || !fullscreenWanted()) return;
    timer = setTimeout(() => { timer = undefined; if (fullscreenWanted() && navigator.userActivation?.isActive !== false) enter(); });
  };
  // If entering lands after the switch went off, leave again.
  const onChange = () => { if (document.fullscreenElement === document.documentElement && !fullscreenWanted()) document.exitFullscreen().catch(() => {}); };
  window.addEventListener("click", onTap, true);
  document.addEventListener("fullscreenchange", onChange);
  return () => { clearTimeout(timer); window.removeEventListener("click", onTap, true); document.removeEventListener("fullscreenchange", onChange); };
}
