// The app's own links into a conversation: what a push notification, an in-page notification and
// the boot route all agree on. The gateway builds them (server/push.mts), the page builds them for
// its own notices (web/src/lib/notification.ts) and reads them back at launch and when a notice is
// clicked while the app is already open (web/src/store/authSlice.ts).
//
//   /?room=<room id>                                         a room
//   /?bot=<slug>[&thread=<id>][&environment=<id>][&request=<id>]   a Bot's chat, one of its threads,
//                                                            a thread on another machine, and the
//                                                            pending request card to bring into view

export type AppRoute = {
  bot?: string | null;
  thread?: string | null;
  /** The T3 environment (machine) the thread lives on; absent for this machine. */
  environment?: string | null;
  room?: string | null;
  /** The pending approval, question or secret request to bring into view. */
  request?: string | null;
};

const ROOM = /^[A-Za-z0-9_-]{1,64}$/;
// A Bot reference as the page keeps it: a slug, or `archived:<thread id>`.
const BOT = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,199}$/;
const ID = /^[\w:.-]{1,256}$/;

const valid = (pattern: RegExp, value: string | null | undefined) => typeof value === "string" && pattern.test(value) ? value : null;

/** A link the app opens on: a room, or a Bot with an optional thread, machine and request. */
export function appRouteUrl(route: AppRoute): string {
  const query = new URLSearchParams();
  const room = valid(ROOM, route.room);
  const bot = valid(BOT, route.bot);
  if (room) query.set("room", room);
  else if (bot) {
    query.set("bot", bot);
    const thread = valid(ID, route.thread);
    if (thread) {
      query.set("thread", thread);
      const environment = valid(ID, route.environment);
      if (environment && environment !== "local") query.set("environment", environment);
    }
    const request = valid(ID, route.request);
    if (request) query.set("request", request);
  }
  return query.size ? `/?${query}` : "/";
}

/**
 * The route a link names. Links are external input (a notification, a pasted URL, an older build),
 * so every part is checked and a malformed one is dropped rather than half-applied.
 */
export function parseAppRoute(search: string): AppRoute {
  const query = new URLSearchParams(search);
  const room = valid(ROOM, query.get("room")?.trim());
  const thread = valid(ID, query.get("thread"));
  const environment = thread ? valid(ID, query.get("environment")) : null;
  return {
    bot: valid(BOT, query.get("bot")),
    thread,
    environment: environment === "local" ? null : environment,
    room,
    request: valid(ID, query.get("request")),
  };
}
