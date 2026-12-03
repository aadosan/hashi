/**
 * Notice a newer deploy while the app runs. The service worker installs a new
 * build in the background, but the open app keeps its old code until it really
 * restarts (an installed iOS app often only resumes). Every build publishes
 * /version.json (vite.config.js); a different commit there means a newer build.
 */

/**
 * @typedef {object} BuildInfo
 * @property {string} [version]  SemVer from package.json (src/app/build-label.js)
 * @property {string} commit
 * @property {number} dataVersion
 */

/** Check at most this often on focus and visibility changes. */
const MIN_INTERVAL_MS = 60_000;

/**
 * @param {BuildInfo} running  this build
 * @param {(deployed: BuildInfo) => void} onNewer  called once per newer commit
 */
export function watchForUpdates(running, onNewer) {
  let last = 0;
  let reported = '';
  const check = async () => {
    if (Date.now() - last < MIN_INTERVAL_MS) return;
    last = Date.now();
    try {
      const res = await fetch('/version.json', { cache: 'no-store' });
      if (!res.ok) return; // dev server, offline
      /** @type {BuildInfo} */
      const deployed = await res.json();
      if (!deployed.commit || deployed.commit === running.commit || deployed.commit === reported)
        return;
      reported = deployed.commit;
      // let the service worker fetch the new build now, so a reload gets it
      (await navigator.serviceWorker?.getRegistration())?.update().catch(() => {});
      onNewer(deployed);
    } catch {
      // offline: try again later
    }
  };
  check();
  window.addEventListener('focus', check);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check();
  });
}
