import { strings } from '../../strings/index.js';

/**
 * Temporary screen used until a milestone implements it.
 * @param {string} title
 */
export function placeholderScreen(title) {
  const section = document.createElement('section');
  section.className = 'screen';
  const h1 = document.createElement('h1');
  h1.textContent = title;
  const p = document.createElement('p');
  p.className = 'muted';
  p.textContent = strings.placeholder.comingSoon;
  section.append(h1, p);
  return section;
}
