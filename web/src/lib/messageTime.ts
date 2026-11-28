const isDate = (date: Date) => !Number.isNaN(date.getTime());
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

// Built once: a long chat formats every bubble on each render.
const clock = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
const full = new Intl.DateTimeFormat([], { dateStyle: "full", timeStyle: "short" });
const shortDay = new Intl.DateTimeFormat([], { day: "numeric", month: "short" });
const shortDayYear = new Intl.DateTimeFormat([], { day: "numeric", month: "short", year: "numeric" });

/** The time of day in the browser's time zone and locale. */
export const clockTime = (date: Date) => clock.format(date);

/** The full date and time, for hover and long-press. */
export const fullTime = (date: Date) => full.format(date);

/** The day divider's text: Today, Yesterday, or the short date (with the year when it isn't this year). */
export function dayLabel(date: Date, now = new Date()) {
  if (sameDay(date, now)) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return "Yesterday";
  return (date.getFullYear() === now.getFullYear() ? shortDay : shortDayYear).format(date);
}

/** A message opens a new day when the one before it is from another local day, or there is none. */
export function startsDay(at: string, before?: string) {
  const date = new Date(at);
  if (!isDate(date)) return false;
  const previous = before ? new Date(before) : null;
  return !previous || !isDate(previous) || !sameDay(previous, date);
}
