// Keys to language models, as they look in a text. The app takes one in a single box and hands it straight to the native
// side (src-tauri/src/ai.rs); anywhere else one turns up it got there by mistake, and goes no further.

/** What the keys of the services start with, and how long the rest is at the least. tools/checkSecrets.mjs looks for the same. */
const KEYS = /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{30,}|AQ\.[A-Za-z0-9_-]{30,})/g;

export const holdsKey = (text: string): boolean => text.search(KEYS) >= 0;
export const withoutKeys = (text: string): string => text.replace(KEYS, '[key]');
