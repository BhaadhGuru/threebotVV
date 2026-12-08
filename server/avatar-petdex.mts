import sharp from 'sharp';
import { storeAvatarImage } from './avatar-images.mts';
import { PETDEX_SHEET_HEIGHT, PETDEX_SHEET_WIDTH } from '../shared/petdex-sheet.mts';

const MAX_SHEET_BYTES = 4 * 1024 * 1024;
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });

/** A Petdex avatar is the small animation sheet the web app drew from a pasted Petdex link, never a URL to fetch from.
 * Only a PNG of exactly the saved layout is accepted, and it is re-encoded as a static PNG. */
export async function decodePetdexSheet(value: unknown) {
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_SHEET_BYTES / 3) * 4 + 32) throw fail('Use a Petdex pet link');
  const match = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) throw fail('Use a Petdex pet link');
  try {
    const bytes = Buffer.from(match[1], 'base64');
    const options = { limitInputPixels: PETDEX_SHEET_WIDTH * PETDEX_SHEET_HEIGHT, failOn: 'warning', animated: false } as const;
    const { format, width, height } = await sharp(bytes, options).metadata();
    if (format !== 'png' || width !== PETDEX_SHEET_WIDTH || height !== PETDEX_SHEET_HEIGHT) throw Error('layout');
    return await sharp(bytes, options).png().toBuffer();
  } catch { throw fail('Use a Petdex pet link'); }
}

/** Clearing and keeping what the Bot already has pass through; a new sheet is checked and stored.
 * A new still without a new sheet drops the pet in the registry's own save, against the stored Bot, so a slow save can't pair a photo with another device's pet. */
export async function avatarPetdexPatch<T extends { avatarPetdex?: unknown; avatarImage?: unknown; [key: string]: unknown }>(bot: { workspaceRoot: string; slug: string; avatarPetdex?: unknown; avatarImage?: unknown }, patch: T): Promise<T> {
  if (!Object.hasOwn(patch, 'avatarPetdex') || patch.avatarPetdex === null) return patch;
  // Resending the sheet it has is a keep only while the still is the one it was drawn with.
  if (patch.avatarPetdex === bot.avatarPetdex) return !Object.hasOwn(patch, 'avatarImage') || patch.avatarImage === bot.avatarImage ? patch : { ...patch, avatarPetdex: null };
  if (typeof patch.avatarImage !== 'string') throw fail('A Petdex pet needs its still picture');
  return { ...patch, avatarPetdex: await storeAvatarImage(bot, await decodePetdexSheet(patch.avatarPetdex)) };
}
