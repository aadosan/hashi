# Setting up your own Hashi

Hashi runs on your own free-tier accounts: **Firebase** (sign-in and sync), **Netlify** (hosting and the
small server functions), **Gemini** (AI assistant) and **Azure AI Speech** (pronunciation). Only the accounts
you list can use your instance. Plan about an hour for the first setup.

You can also run Hashi with nothing but `npm run dev`: without the Firebase values in `.env` it works in
local-only mode on this browser's storage (no sync, no AI, no pronunciation).

## 0. Requirements

- Node.js 22+ and npm, Git.
- A Google account (Firebase, Gemini) and a GitHub account (Netlify deploys from it).
- Java 21+ only if you want to run the Firestore emulator tests (`npm run test:emulator`).

On a corporate network with TLS inspection, let Node trust the system certificates:
`NODE_OPTIONS=--use-system-ca` (PowerShell: `$env:NODE_OPTIONS = '--use-system-ca'`).

```bash
git clone https://github.com/<you>/hashi.git
cd hashi
npm ci
cp .env.example .env
```

## 1. Firebase

1. https://console.firebase.google.com → **Create a project** (Google Analytics is not needed). Note the
   **Project ID**.
2. **Build → Authentication → Get started → Sign-in method → Google → Enable**.
3. **Build → Firestore Database → Create database**, production mode, a location near you (it cannot be
   changed later).
4. **Project settings → General → Your apps → Web (`</>`)**, register an app (no Firebase Hosting). Copy the
   values of `firebaseConfig` into `.env`:

   | `.env`                              | `firebaseConfig`                                   |
   | ----------------------------------- | -------------------------------------------------- |
   | `VITE_FIREBASE_API_KEY`             | `apiKey`                                           |
   | `VITE_FIREBASE_AUTH_DOMAIN`         | `authDomain` (locally; on Netlify see step 3)      |
   | `VITE_FIREBASE_PROJECT_ID`          | `projectId`                                        |
   | `VITE_FIREBASE_APP_ID`              | `appId`                                            |
   | `VITE_FIREBASE_MESSAGING_SENDER_ID` | `messagingSenderId`                                |
   | `FIREBASE_PROJECT_ID`               | `projectId` (the server functions verify sign-ins) |

5. Firebase CLI (already a dev dependency): `npx firebase login`, then `npx firebase use --add` and pick your
   project (alias `default`).

## 2. First sign-in and access rules

Firestore rules admit only the uids in `ALLOWED_UIDS`; the rules file is generated from
`firestore.rules.template` so no uid is ever committed.

1. `npm run dev`, open http://localhost:5173, **Sign in with Google**.
2. The app shows **"Access not set up yet"** with your uid → **Copy uid**.
3. In `.env`: `ALLOWED_UIDS=<your uid>` (more accounts: comma-separated).
4. `npm run deploy:rules` (generates `build/firestore.rules`, deploys rules and indexes).
5. Reload the app: you are in. A new account is asked what it studies and gets a short practice deck.

## 3. Netlify

1. Edit `netlify.toml`: replace `YOUR-FIREBASE-PROJECT-ID` in the `/__/auth/*` redirect with your project id,
   commit and push. (Google sign-in in the installed iPhone app needs the sign-in pages on your own domain.)
2. https://app.netlify.com → **Add new site → Import an existing project → GitHub** → your fork. Build
   settings come from `netlify.toml`.
3. **Site configuration → Environment variables**: every variable from your `.env`. Mark the server keys as secret (`GEMINI_*`, `AZURE_SPEECH_KEY`,
   `VAPID_PRIVATE_KEY`, `FIREBASE_PRIVATE_KEY`); the `VITE_*` values are public (they are built into the app),
   so do not mark them secret,
   with one difference: `VITE_FIREBASE_AUTH_DOMAIN` = your Netlify domain (e.g. `my-hashi.netlify.app`), not
   `firebaseapp.com`. `VITE_*` values are built into the app, so add them before the first deploy (or
   redeploy after changing them).
4. Firebase console → **Authentication → Settings → Authorized domains → Add domain**: your Netlify domain.
5. https://console.cloud.google.com/apis/credentials (your Firebase project) → **OAuth 2.0 Client IDs → Web
   client** → add `https://<your domain>` to **Authorized JavaScript origins** and
   `https://<your domain>/__/auth/handler` to **Authorized redirect URIs**. It can take a few minutes.

Every push to the production branch deploys. A branch deploy (e.g. `staging`) gets its own address
`https://staging--<site>.netlify.app`; the top bar shows which environment and version you are on.

## 4. AI assistant (Gemini)

1. https://aistudio.google.com → **Get API key** (the free tier is enough).
2. `GEMINI_TEXT_API_KEY` = the key. Optionally `GEMINI_KEYS` = `uid=key` pairs to give an account its own key.
3. `GEMINI_MODEL` (strong models: kanji breakdown, own questions) and `GEMINI_FALLBACK_MODEL` (lite models:
   explain, examples): comma-separated model ids, best first. Free-tier quotas are per model, so the next
   model answers when one is over its quota. `.env.example` has a working list.

Locally `npm run dev` serves `/api/ai` from the same function, reading `.env`.

## 5. Pronunciation (Azure AI Speech)

1. https://portal.azure.com → create a **Speech** resource, pricing tier **Free F0** (0.5 M characters a month;
   over the quota Azure answers 429 and bills nothing).
2. `AZURE_SPEECH_KEY` = **KEY 1** of the resource, `AZURE_SPEECH_REGION` = its region (e.g. `eastus`).

An Azure **free account** subscription is disabled when its trial ends, and then every key of it is refused
(the app says "Azure refused the speech key"). Upgrade the subscription to Pay-As-You-Go: the resource stays
on F0 and still costs nothing. A budget alert of 1 USD in **Cost Management** is a good safety net.

## 6. Study reminders (web push)

1. Firebase console → **Project settings → Service accounts → Generate new private key**. From the JSON:
   `FIREBASE_CLIENT_EMAIL` = `client_email`, `FIREBASE_PRIVATE_KEY` = `private_key` (the whole value with its
   `\n`). This key bypasses the rules: keep it secret, never commit it.
2. `npx web-push generate-vapid-keys` → `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and the same public key as
   `VITE_VAPID_PUBLIC_KEY`.
3. After the deploy, Netlify → **Functions** lists `reminders` as **Scheduled** (hourly).
4. In the app: Settings → Notifications → **Enable on this device**, then **Send a test notification**.

## 7. iPhone

Open your site in **Safari** → **Share → Add to Home Screen**, start Hashi from the icon and sign in. Push
notifications work only in the app added to the Home Screen (iOS 16.4+).

## Updating

Pull the changes into your fork and push; Netlify deploys. Installed apps show "New version · reload" in the
top bar. If a release notes a new data version (CHANGELOG), deploy the app first and the rules
(`npm run deploy:rules`) after every device has reloaded.
