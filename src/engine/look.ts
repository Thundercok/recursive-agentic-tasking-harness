/** How the Desk is drawn: a map at night, or plain paper. */
export type Look = 'map' | 'paper';

const KEY = 'rat-desk-look-v1';

export function readLook(storage: Pick<Storage, 'getItem'> | null | undefined): Look {
  try {
    return storage?.getItem(KEY) === 'paper' ? 'paper' : 'map';
  } catch {
    return 'map'; // storage is off in a private window
  }
}

/** Draws the page in this look from now on. */
export function applyLook(look: Look, save = true): void {
  document.documentElement.dataset.look = look;
  if (!save) return;
  try {
    window.localStorage.setItem(KEY, look);
  } catch {
    // It holds until the page is closed
  }
}
