/*
 * Four test photos kept on the repo's `test-photos` branch, so they never sync into the app's own files
 * (AI Studio pulls `main`). The repo is public, so the browser can fetch them straight from GitHub.
 * The first one is the widest view, so it is the photo the scene is created from.
 */
const BASE = 'https://raw.githubusercontent.com/Danwardo/ai2/test-photos/';

export const TEST_PHOTO_NAMES = [
  'four-teak-adirondack-family-chair-set-7.jpg',
  'four-teak-adirondack-family-chair-set-1.jpg',
  'four-teak-adirondack-family-chair-set-3.jpg',
  'four-teak-adirondack-family-chair-set-5.jpg',
];

export const DEFAULT_SCENE_DESCRIPTION = 'walled cottage garden in june, sunny day, no house in background. hydrangeas and roses';

export async function loadTestPhotos(): Promise<File[]> {
  return Promise.all(TEST_PHOTO_NAMES.map(async name => {
    const response = await fetch(BASE + name, { cache: 'force-cache' });
    if (!response.ok) throw new Error(`The test photo ${name} could not be loaded from GitHub (${response.status}).`);
    return new File([await response.blob()], name, { type: 'image/jpeg' });
  }));
}

/** Small settings kept in this browser between visits. Storage can be unavailable (private windows). */
export function readSetting(key: string): string | null {
  try {
    return localStorage.getItem('scene-studio:' + key);
  } catch {
    return null;
  }
}

export function writeSetting(key: string, value: string) {
  try {
    localStorage.setItem('scene-studio:' + key, value);
  } catch {
    // Not kept; the app still works.
  }
}
