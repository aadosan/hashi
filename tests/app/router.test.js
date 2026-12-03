import { describe, expect, it } from 'vitest';
import { matchRoute } from '../../src/app/router.js';

const render = () => /** @type {any} */ (null);
const routes = [
  { path: '/', render },
  { path: '/study/:deckId', render },
  { path: '/library', render },
];

describe('matchRoute', () => {
  it('matches the root path', () => {
    expect(matchRoute(routes, '/')?.route.path).toBe('/');
  });

  it('extracts and decodes params', () => {
    const m = matchRoute(routes, '/study/Japanese%3A%3AN5');
    expect(m?.route.path).toBe('/study/:deckId');
    expect(m?.params).toEqual({ deckId: 'Japanese::N5' });
  });

  it('ignores trailing slashes', () => {
    expect(matchRoute(routes, '/library/')?.route.path).toBe('/library');
  });

  it('returns null for unknown paths', () => {
    expect(matchRoute(routes, '/nope')).toBeNull();
    expect(matchRoute(routes, '/study')).toBeNull();
  });
});
