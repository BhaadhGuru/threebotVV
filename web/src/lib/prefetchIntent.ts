/** How long a pointer rests on a row before it counts as intent to open it. */
export const HOVER_INTENT_MS = 80;

/**
 * Hover intent for prefetching: a pointer that rests on a row for a moment runs `start`, one
 * passing over it does not, and a touch runs it at once (the tap follows within milliseconds).
 * `start` decides for itself whether anything is left to fetch.
 */
export function prefetchIntent(start: () => void, delay = HOVER_INTENT_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => { clearTimeout(timer); timer = undefined; };
  return {
    enter(pointerType: string) {
      if (pointerType === "touch") return;
      cancel();
      timer = setTimeout(() => { timer = undefined; start(); }, delay);
    },
    leave: cancel,
    touch() { cancel(); start(); },
    cancel,
  };
}
