import { useLayoutEffect, useRef, type RefObject } from "react";

// The phone's navigation gesture: a swipe from the left edge drags the open screen off to the right,
// over the Bot list it goes back to, and a swipe left on the list brings back the chat it left. The
// finger moves the screen directly; on release it completes past a third of the width or on a flick.
// index.css draws it from the attributes and custom properties set here on the shell.

/** A back swipe starts this close to the left edge, clear of the message swipe that cites a reply. */
export const EDGE_ZONE = 28;
/** Movement before the swipe decides between itself and the page's own vertical scroll. */
export const LOCK_DISTANCE = 10;
/** A release past this share of the width completes the swipe. */
export const COMMIT_FRACTION = 0.35;
/** A release this fast (px/ms) completes the swipe, or this fast back cancels it, wherever it is. */
export const FLICK_VELOCITY = 0.45;

export type SwipeDirection = "back" | "forward";
type Sample = { x: number; t: number };

/**
 * What a touch has become once it moved: a back swipe (rightwards, from the edge), a forward swipe
 * (leftwards), "none" (a scroll, or a direction nothing answers to), or null while it is too short to tell.
 */
export function lockSwipe(dx: number, dy: number, can: { back: boolean; forward: boolean }): SwipeDirection | "none" | null {
  if (Math.hypot(dx, dy) < LOCK_DISTANCE) return null;
  if (Math.abs(dx) < Math.abs(dy) * 1.2) return "none";
  if (dx > 0 && can.back) return "back";
  if (dx < 0 && can.forward) return "forward";
  return "none";
}

/** How far the screen has moved, 0 to 1, for a finger `dx` from where it started. */
export function swipeProgress(direction: SwipeDirection, dx: number, width: number): number {
  if (width <= 0) return 0;
  return Math.min(1, Math.max(0, (direction === "back" ? dx : -dx) / width));
}

/** The finger's speed over its last ~100ms, in px/ms along the swipe's direction. */
export function swipeVelocity(direction: SwipeDirection, samples: readonly Sample[]): number {
  const last = samples.at(-1);
  if (!last) return 0;
  const first = samples.find((sample) => last.t - sample.t <= 100) ?? last;
  const dt = last.t - first.t;
  if (dt <= 0) return 0;
  const v = (last.x - first.x) / dt;
  return direction === "back" ? v : -v;
}

/** Whether a released swipe completes: flicked on, or past the threshold and not flicked back. */
export function swipeCommits(progress: number, velocity: number): boolean {
  if (velocity >= FLICK_VELOCITY) return progress > 0;
  if (velocity <= -FLICK_VELOCITY) return false;
  return progress >= COMMIT_FRACTION;
}

const SURFACE = '[aria-modal="true"], [role="dialog"], dialog[open], [data-popover], [role="menu"], [role="listbox"]';

/** An element between the touch and the shell that scrolls sideways: that drag belongs to it. */
function scrollsSideways(target: Element | null, shell: HTMLElement): boolean {
  for (let node = target; node && node !== shell; node = node.parentElement) {
    if (node.scrollWidth <= node.clientWidth + 1) continue;
    const overflow = getComputedStyle(node).overflowX;
    if (overflow === "auto" || overflow === "scroll") return true;
  }
  return false;
}

/** Whether a touch is somewhere a navigation swipe must leave alone. */
function claimedElsewhere(target: EventTarget | null, shell: HTMLElement): boolean {
  if (!(target instanceof Element) || !shell.contains(target)) return true;
  // A sheet, viewer, menu or details panel is open: its own gestures and dismissal apply.
  if (document.querySelector(SURFACE)) return true;
  // Selected text: the drag moves a selection handle.
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.toString()) return true;
  if (target.closest('input[type="range"], [data-no-edge-swipe]')) return true;
  return scrollsSideways(target, shell);
}

let backSwipeShell: HTMLElement | null = null;
/**
 * Whether a touch at this x starts a back swipe instead of something under it. A message's own
 * swipe (cite a reply) doesn't start here, so the two never move at once.
 */
export function inBackSwipeZone(clientX: number): boolean {
  return !!backSwipeShell && clientX - backSwipeShell.getBoundingClientRect().left <= EDGE_ZONE;
}

export type EdgeSwipeOptions = {
  /** Changes whenever the screen does: a swipe in flight settles, and the shell is reset. */
  route: string;
  /** Back from this screen, and whether the Bot list is what Back returns to (it shows beneath). */
  back: { underlay: () => "list" | "none"; go: () => void } | null;
  /** Forward from the Bot list to the chat it left. */
  forward: { go: () => void } | null;
};

type Gesture = {
  pointerId: number;
  x: number;
  y: number;
  width: number;
  can: { back: boolean; forward: boolean };
  direction: SwipeDirection | null;
  samples: Sample[];
};

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The edge swipe on a phone's shell (see the file comment). Touch and pen only; one finger. */
export function useEdgeSwipe(shell: RefObject<HTMLElement | null>, options: EdgeSwipeOptions): void {
  const latest = useRef(options);
  latest.current = options;
  const backOn = !!options.back, forwardOn = !!options.forward;

  // Per screen: a new one (a completed swipe, Back, a notification) gets the shell back as it is
  // normally drawn, before it paints, so the screen that arrives never shows at the swiped offset.
  useLayoutEffect(() => {
    const element = shell.current;
    if (!element || (!backOn && !forwardOn)) return;
    if (backOn) backSwipeShell = element;
    let gesture: Gesture | null = null;
    let settling = 0;
    let frame = 0;
    let offset = 0;

    const draw = () => {
      frame = 0;
      if (!gesture?.direction) return;
      element.style.setProperty("--edge-offset", `${offset}px`);
      element.style.setProperty("--edge-progress", String(swipeProgress(gesture.direction, offset, gesture.width)));
    };
    const stopTracking = () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", cancel, true);
      window.removeEventListener("pointerdown", secondFinger, true);
    };
    /** Animate to `to` (px), then run `done`. With reduced motion the screen moves at once. */
    const settle = (direction: SwipeDirection, to: number, velocity: number, done: () => void) => {
      const distance = Math.abs(to - offset);
      const duration = reducedMotion() ? 0 : Math.round(Math.min(280, Math.max(140, distance / Math.max(Math.abs(velocity), 1.1))));
      element.dataset.edgeSettling = "";
      element.style.setProperty("--edge-settle", `${duration}ms`);
      offset = to;
      element.style.setProperty("--edge-offset", `${to}px`);
      element.style.setProperty("--edge-progress", String(swipeProgress(direction, to, element.clientWidth)));
      settling = window.setTimeout(() => { settling = 0; done(); }, duration);
    };

    function start(event: PointerEvent) {
      window.removeEventListener("click", swallowClick, true);
      if (gesture || settling || (event.pointerType !== "touch" && event.pointerType !== "pen") || !event.isPrimary) return;
      const current = latest.current;
      const left = element!.getBoundingClientRect().left;
      const can = { back: !!current.back && event.clientX - left <= EDGE_ZONE, forward: !!current.forward };
      if ((!can.back && !can.forward) || claimedElsewhere(event.target, element!)) return;
      gesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, width: element!.clientWidth, can, direction: null, samples: [{ x: event.clientX, t: event.timeStamp }] };
      window.addEventListener("pointermove", move, true);
      window.addEventListener("pointerup", release, true);
      window.addEventListener("pointercancel", cancel, true);
      window.addEventListener("pointerdown", secondFinger, true);
    }
    function move(event: PointerEvent) {
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
      if (!gesture.direction) {
        const locked = lockSwipe(dx, dy, gesture.can);
        if (locked === null) return;
        if (locked === "none") { gesture = null; stopTracking(); return; }
        gesture.direction = locked;
        element!.dataset.edgeSwipe = locked;
        element!.dataset.edgeUnderlay = locked === "back" ? latest.current.back?.underlay() ?? "none" : "none";
        element!.style.setProperty("--edge-width", `${gesture.width}px`);
      }
      gesture.samples.push({ x: event.clientX, t: event.timeStamp });
      if (gesture.samples.length > 12) gesture.samples.shift();
      offset = gesture.direction === "back" ? Math.min(gesture.width, Math.max(0, dx)) : Math.max(-gesture.width, Math.min(0, dx));
      if (!frame) frame = window.requestAnimationFrame(draw);
    }
    function release(event: PointerEvent) {
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      const { direction, width, samples } = gesture;
      gesture = null;
      stopTracking();
      if (!direction) return;
      if (frame) { window.cancelAnimationFrame(frame); frame = 0; }
      // A drag never ends as a tap on whatever is under the finger. The next touch's own tap is the
      // user's: its pointerdown lifts the guard (start, above).
      window.addEventListener("click", swallowClick, { capture: true, once: true });
      window.setTimeout(() => window.removeEventListener("click", swallowClick, true), 300);
      samples.push({ x: event.clientX, t: event.timeStamp });
      const velocity = swipeVelocity(direction, samples);
      if (!swipeCommits(swipeProgress(direction, offset, width), velocity)) {
        settle(direction, 0, velocity, () => resetShell(element!));
        return;
      }
      const go = direction === "back" ? latest.current.back?.go : latest.current.forward?.go;
      settle(direction, direction === "back" ? width : -width, velocity, () => {
        const route = latest.current.route;
        go?.();
        // Back can be refused (an editor asks to keep its draft): the screen returns to its place.
        settling = window.setTimeout(() => {
          settling = 0;
          if (latest.current.route === route && element!.dataset.edgeSwipe) settle(direction, 0, 0, () => resetShell(element!));
        }, 400);
      });
    }
    function cancel(event: PointerEvent) {
      if (!gesture || event.pointerId !== gesture.pointerId) return;
      abandon();
    }
    function secondFinger(event: PointerEvent) {
      if (gesture && event.pointerId !== gesture.pointerId) abandon();
    }
    function abandon() {
      const direction = gesture?.direction;
      gesture = null;
      stopTracking();
      if (frame) { window.cancelAnimationFrame(frame); frame = 0; }
      if (direction) settle(direction, 0, 0, () => resetShell(element!));
    }

    window.addEventListener("pointerdown", start, { capture: true, passive: true });
    return () => {
      window.removeEventListener("pointerdown", start, true);
      window.removeEventListener("click", swallowClick, true);
      stopTracking();
      window.clearTimeout(settling);
      if (frame) window.cancelAnimationFrame(frame);
      if (backSwipeShell === element) backSwipeShell = null;
      resetShell(element);
    };
  }, [shell, backOn, forwardOn, options.route]);
}

function swallowClick(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
}

function resetShell(element: HTMLElement) {
  delete element.dataset.edgeSwipe;
  delete element.dataset.edgeUnderlay;
  delete element.dataset.edgeSettling;
  for (const name of ["--edge-offset", "--edge-progress", "--edge-width", "--edge-settle"]) element.style.removeProperty(name);
}
