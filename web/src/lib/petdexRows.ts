// What a saved Petdex sheet plays for each avatar state. Kept apart from ./petdex, which talks to Petdex, so rendering a
// saved pet (in the startup bundle) never carries the picker's network code.
import { PETDEX_SHEET_ROWS } from "../../../shared/petdex-sheet.mts";

/** Which row of the saved sheet (see shared/petdex-sheet.mts) plays for a state. */
export const petdexSheetRow = (state: string) => PETDEX_SHEET_ROWS.indexOf(petdexStateRow(state));

/** Rows in Petdex's stable 8x9 activity atlas, selected for Threebot avatar states. */
export function petdexStateRow(state: string): number {
  if (["failed", "angry", "alerting", "notifying", "scared", "sad"].includes(state)) return 5;
  if (["waiting", "listening", "confused", "surprised", "shy"].includes(state)) return 6;
  if (["happy", "excited", "celebrate", "laughing", "proud", "playful"].includes(state)) return 3;
  if (["thinking", "searching", "curious", "suspicious", "writing"].includes(state)) return 8;
  if (["working", "sending", "receiving", "uploading", "dictating", "spawning", "progress"].includes(state)) return 7;
  if (["orbit", "bouncing", "dragging", "waking"].includes(state)) return 4;
  return 0;
}
