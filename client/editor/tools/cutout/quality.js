// The quality of a background removal the user picks (docs/EDITOR.md, server cutout, picker): fast (u2netp)
// or good (RMBG-1.4), remembered in localStorage. Pure apart from the storage argument.
const KEY = 'wb-cutout-quality';

export const QUALITIES = ['fast', 'good'];

// 'fast' | 'good'; nothing stored, something else or no storage is good
export function readQuality(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(KEY) === 'fast' ? 'fast' : 'good';
  } catch {
    return 'good';
  }
}

export function writeQuality(quality, storage = globalThis.localStorage) {
  try {
    if(quality === 'fast') storage?.setItem(KEY, 'fast');
    else storage?.removeItem(KEY);
  } catch {}
}

// what POST /api/cutout takes for a picked quality
export const serverQuality = quality => (quality === 'fast' ? 'fast' : 'normal');
