/** @typedef {'system' | 'light' | 'dark'} Theme */

/**
 * Apply a theme. "system" removes the attribute so CSS follows prefers-color-scheme.
 * @param {Theme} theme
 */
export function applyTheme(theme) {
  const root = document.documentElement;
  if (theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
}
