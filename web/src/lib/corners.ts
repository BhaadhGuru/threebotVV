// Square corners is a per-device look: html[data-corners="square"] zeroes every CSS radius.
const KEY = "bot.corners";

export function squareCorners(): boolean {
  try { return localStorage.getItem(KEY) === "square"; } catch { return false; }
}

export function applyCorners(square = squareCorners()) {
  if (square) document.documentElement.dataset.corners = "square";
  else delete document.documentElement.dataset.corners;
}

export function setSquareCorners(square: boolean) {
  try { if (square) localStorage.setItem(KEY, "square"); else localStorage.removeItem(KEY); } catch { /* Storage may be unavailable. */ }
  applyCorners(square);
}
