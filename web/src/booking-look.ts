// Visual preferences shared across Invitation, Admin and Check views:
// skin (compact / apple) and colour scheme (auto / light / dark).
// Stored only in this browser. Storage may be unavailable, so every access is guarded.

export type Skin = 'compact' | 'apple';
export type Scheme = 'auto' | 'light' | 'dark';
export interface Look { skin: Skin; scheme: Scheme }

const skinKey = 'booking-skin';
const schemeKey = 'booking-scheme';
const darkQuery = '(prefers-color-scheme: dark)';

function read(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function write(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* The preference simply is not remembered. */ }
}

function load(): Look {
  const skin = read(skinKey), scheme = read(schemeKey);
  return {
    skin: skin === 'apple' || skin === 'compact' ? skin : 'compact',
    scheme: scheme === 'light' || scheme === 'dark' ? scheme : 'auto',
  };
}

let current: Look | undefined;
const pages = new Set<HTMLElement>();

export function setThemeColor(color: string) {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta && meta.content !== color) meta.content = color;
}

export function getLook(): Look {
  current ??= load();
  return { ...current };
}

export function effectiveScheme(scheme: Scheme = getLook().scheme): 'light' | 'dark' {
  return scheme === 'auto' ? (window.matchMedia(darkQuery).matches ? 'dark' : 'light') : scheme;
}

function paint(page: HTMLElement) {
  const look = getLook();
  const scheme = effectiveScheme(look.scheme);
  page.dataset.skin = look.skin;
  page.dataset.scheme = scheme;
  setThemeColor(scheme === 'dark' ? '#090A0D' : '#F8F9FB');
}

/** Change the look, remember it, and repaint every registered page. */
export function setLook(change: Partial<Look>) {
  current = { ...getLook(), ...change };
  write(skinKey, current.skin);
  write(schemeKey, current.scheme);
  pages.forEach(paint);
}

/** Toggle between light and dark schemes and return the new effective scheme. */
export function toggleScheme(): 'light' | 'dark' {
  const next = effectiveScheme() === 'dark' ? 'light' : 'dark';
  setLook({ scheme: next });
  return next;
}

/** Start applying the look to a page container element. Returns a disposer. */
export function registerLookTarget(page: HTMLElement): () => void {
  pages.add(page);
  paint(page);
  const query = window.matchMedia(darkQuery);
  const follow = () => { if (getLook().scheme === 'auto') paint(page); };
  query.addEventListener('change', follow);
  return () => { pages.delete(page); query.removeEventListener('change', follow); };
}
