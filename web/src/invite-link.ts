export function isInviteToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{22,256}$/.test(value);
}

// Only return a local fragment. A pasted URL must never become a navigation target.
export function inviteFragment(input: string, origin: string): string | null {
  const value = input.trim();
  if (!/^(https?:\/\/|\/?#\/i\/)/i.test(value) || /[\s\\]/.test(value)) return null;
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin || url.username || url.password || url.search || !url.hash.startsWith('#/i/')) return null;
    return isInviteToken(url.hash.slice(4)) ? url.hash : null;
  } catch {
    return null;
  }
}
