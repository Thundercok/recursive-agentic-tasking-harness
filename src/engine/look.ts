/** What lies under the graph: land made of six-sided tiles, or plain boxes. */
export type Look = 'map' | 'paper';
export type Theme = 'dark' | 'light';

const LOOK_KEY = 'rat-desk-look-v1';
const THEME_KEY = 'rat-desk-theme-v1';

type Reader = Pick<Storage, 'getItem'> | null | undefined;

function read(storage: Reader, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null; // storage is off in a private window
  }
}

function save(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // It holds until the page is closed
  }
}

export function readLook(storage: Reader): Look {
  return read(storage, LOOK_KEY) === 'paper' ? 'paper' : 'map';
}

export function readTheme(storage: Reader): Theme {
  return read(storage, THEME_KEY) === 'light' ? 'light' : 'dark';
}

/** Draws the page as last chosen. Call before the first render. */
export function showSavedLook(storage: Reader): void {
  document.documentElement.dataset.look = readLook(storage);
  showTheme(readTheme(storage));
}

function showTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  // The bar around the page on a tablet; the same as --bg
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#161615' : '#F8F8F6');
}

export function applyLook(look: Look): void {
  document.documentElement.dataset.look = look;
  save(LOOK_KEY, look);
}

export function applyTheme(theme: Theme): void {
  showTheme(theme);
  save(THEME_KEY, theme);
}
