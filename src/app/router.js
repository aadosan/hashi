/**
 * @typedef {object} Route
 * @property {string} path  Pattern like "/study/:deckId"
 * @property {(ctx: {params: Record<string, string>}) => HTMLElement} render
 */

/**
 * Match a pathname against route patterns. Pure; no DOM.
 * @param {Route[]} routes
 * @param {string} pathname
 * @returns {{route: Route, params: Record<string, string>} | null}
 */
export function matchRoute(routes, pathname) {
  const parts = splitPath(pathname);
  for (const route of routes) {
    const pattern = splitPath(route.path);
    if (pattern.length !== parts.length) continue;
    /** @type {Record<string, string>} */
    const params = {};
    let ok = true;
    for (let i = 0; i < pattern.length; i++) {
      if (pattern[i].startsWith(':')) {
        params[pattern[i].slice(1)] = decodeURIComponent(parts[i]);
      } else if (pattern[i] !== parts[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return { route, params };
  }
  return null;
}

/** @param {string} path */
function splitPath(path) {
  return path.split('/').filter(Boolean);
}

/**
 * History API router. Intercepts clicks on same-origin <a data-link>.
 * @param {HTMLElement} outlet
 * @param {Route[]} routes
 * @param {() => HTMLElement} notFound
 * @param {(pathname: string) => void} [onChange]
 */
export function createRouter(outlet, routes, notFound, onChange) {
  function render() {
    // let the current screen clean up (key handlers, audio)
    outlet.firstElementChild?.dispatchEvent(new Event('screen:leave'));
    const match = matchRoute(routes, location.pathname);
    const view = match ? match.route.render({ params: match.params }) : notFound();
    outlet.replaceChildren(view);
    window.scrollTo(0, 0);
    onChange?.(location.pathname);
  }

  /** @param {string} path */
  function navigate(path) {
    if (path === location.pathname) return;
    history.pushState(null, '', path);
    render();
  }

  document.addEventListener('click', (e) => {
    const a = /** @type {HTMLElement} */ (e.target).closest?.('a[data-link]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    navigate(/** @type {HTMLAnchorElement} */ (a).pathname);
  });
  window.addEventListener('popstate', render);

  return { render, navigate };
}
