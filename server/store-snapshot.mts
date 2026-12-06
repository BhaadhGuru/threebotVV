import { promises as fs } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import type { SnapshotName, ThreebotDb } from "./db.mts";

/** Called under the store's writer lock. Polling a manifest must never make this copy newer. */
export async function flushStoreSnapshot(db: ThreebotDb, name: SnapshotName, file: string, value: unknown, empty: boolean) {
  const contents = JSON.stringify(value);
  let previous: string | undefined;
  try { previous = await fs.readFile(file, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const stat = previous === undefined ? null : await fs.stat(file);
  // Keep the original bytes from a file-backed peer when only JSON formatting differs.
  let same = previous === contents;
  if (!same && previous !== undefined) {
    try { same = isDeepStrictEqual(JSON.parse(previous), value); } catch { /* rebuild damaged JSON from SQLite */ }
  }
  let stamp = db.getMeta(`snapshot:${name}`);
  if (stamp === null) {
    // Bootstrap pre-sync databases and legacy JSON. A pristine store cannot supersede a populated peer.
    const initial = same && stat ? Math.floor(stat.mtimeMs) : empty && !stat ? 0 : Date.now();
    stamp = String(db.recordSnapshotTime(name, initial));
  }
  if (same && stat && Math.round(stat.mtimeMs) === Number(stamp)) return;
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + ".snapshot.tmp";
  await fs.writeFile(tmp, same && previous !== undefined ? previous : contents, { mode: 0o600 });
  const time = new Date(Number(stamp));
  await fs.utimes(tmp, time, time);
  await fs.rename(tmp, file);
}
