import type { RoomSummary } from "./rooms";
import type { Bot } from "./types";

/**
 * All section names the user can pick from: saved sections in their configured
 * order, followed by any section already assigned to a Bot or Room that hasn't
 * been persisted in `settings.sections` yet.
 */
export function availableSections(
  saved: readonly string[] | null | undefined,
  bots?: Record<string, Pick<Bot, "section">>,
  rooms?: Record<string, Pick<RoomSummary, "section">>,
): string[] {
  const names: string[] = [];
  const add = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    if (trimmed && !names.includes(trimmed)) names.push(trimmed);
  };
  for (const name of saved ?? []) add(name);
  for (const bot of Object.values(bots ?? {})) add(bot.section);
  for (const room of Object.values(rooms ?? {})) add(room.section);
  return names;
}
