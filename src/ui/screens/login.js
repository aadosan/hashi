/**
 * Sign-in with Google (SPEC §2). Desktop browsers use a popup; the installed iOS
 * PWA (standalone) and blocked popups fall back to a full-page redirect, whose
 * result is read here with getRedirectResult after the page reloads. Auth has no
 * default resolver (see firebase.js), so every call passes it explicitly.
 */
import {
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  browserPopupRedirectResolver,
} from 'firebase/auth';
import { h, mount } from '../dom.js';
import { strings } from '../../strings/index.js';

const t = strings.auth;

const isStandalone = () =>
  /** @type {any} */ (navigator).standalone === true ||
  window.matchMedia?.('(display-mode: standalone)').matches;

/**
 * @param {HTMLElement} root
 * @param {import('firebase/auth').Auth} auth
 * @returns {Promise<import('firebase/auth').User>}
 */
export function showLogin(root, auth) {
  return new Promise((resolve) => {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const error = h('p', { class: 'warning small', hidden: true });
    const button = h('button', { class: 'btn primary google-btn', type: 'button' }, t.signInGoogle);

    /** @param {string} msg */
    const fail = (msg) => {
      error.textContent = msg;
      error.hidden = false;
      button.disabled = false;
      button.textContent = t.signInGoogle;
    };

    // back from a redirect sign-in: the user (or its error) arrives here
    if (navigator.onLine)
      getRedirectResult(auth, browserPopupRedirectResolver)
        .then((cred) => cred && resolve(cred.user))
        .catch((e) => fail(`${t.failed} (${e?.code ?? e})`));

    button.addEventListener('click', async () => {
      error.hidden = true;
      if (!navigator.onLine) return fail(t.offline);
      button.disabled = true;
      button.textContent = t.signingIn;
      try {
        if (isStandalone()) {
          await signInWithRedirect(auth, provider, browserPopupRedirectResolver);
          return; // the page navigates away
        }
        const cred = await signInWithPopup(auth, provider, browserPopupRedirectResolver);
        resolve(cred.user);
      } catch (e) {
        const code = /** @type {any} */ (e)?.code;
        if (
          code === 'auth/popup-blocked' ||
          code === 'auth/operation-not-supported-in-this-environment'
        ) {
          await signInWithRedirect(auth, provider, browserPopupRedirectResolver);
          return;
        }
        if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request')
          return fail('');
        fail(`${t.failed} (${code ?? e})`);
      }
    });

    mount(
      root,
      h(
        'main',
        { class: 'login' },
        h(
          'div',
          { class: 'login-form' },
          // the app icon, rounded like on the home screen
          h('img', {
            class: 'login-logo',
            src: '/icons/icon-192.png',
            alt: '',
            width: 72,
            height: 72,
          }),
          h('h1', null, strings.appName),
          h('p', { class: 'muted' }, t.intro),
          button,
          error,
        ),
      ),
    );
  });
}

/**
 * Shown when the signed-in account is not in ALLOWED_UIDS (Firestore denies access).
 * Shows the uid so it can be added to .env before deploying the rules.
 * @param {HTMLElement} root
 * @param {import('firebase/auth').User} user
 * @param {() => Promise<void>} signOut
 */
export function showNotAllowed(root, user, signOut) {
  const uid = h('code', { class: 'uid' }, user.uid);
  mount(
    root,
    h(
      'main',
      { class: 'login' },
      h(
        'div',
        { class: 'login-form' },
        h('h1', null, t.notAllowedTitle),
        h('p', null, t.notAllowedBody(user.email ?? '')),
        h('p', { class: 'muted small' }, t.yourUid),
        uid,
        h(
          'div',
          { class: 'actions-row' },
          h(
            'button',
            {
              class: 'btn',
              type: 'button',
              onclick: () => navigator.clipboard?.writeText(user.uid),
            },
            t.copyUid,
          ),
          h('button', { class: 'btn', type: 'button', onclick: () => signOut() }, t.signOut),
        ),
      ),
    ),
  );
}
