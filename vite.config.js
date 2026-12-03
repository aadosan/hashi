import { defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { execSync } from 'node:child_process';
import { DATA_VERSION } from './src/app/version.js';
import pkg from './package.json' with { type: 'json' };

/** Short commit of this build: Netlify's COMMIT_REF, else the local checkout. */
function commit() {
  if (process.env.COMMIT_REF) return process.env.COMMIT_REF.slice(0, 7);
  try {
    return execSync('git rev-parse --short=7 HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

/** Local routes of the Netlify Functions: path, module, handler factory. */
const LOCAL_FUNCTIONS = [
  ['/api/ai', 'netlify/functions/ai.mjs', 'createAiHandler'],
  ['/api/tts', 'netlify/functions/tts.mjs', 'createTtsHandler'],
  ['/api/push-test', 'netlify/functions/push-test.mjs', 'createPushTestHandler'],
  ['/api/optimize', 'netlify/functions/optimize.mjs', 'createOptimizeHandler'],
];

/**
 * Serve the /api functions from netlify/functions in `vite` and `vite preview`,
 * with the server-only keys from .env, so they work locally without
 * netlify-cli. Production uses the deployed Netlify Functions.
 */
function functionsLocally() {
  /** @type {Record<string, string>} */
  let env = {};
  /** @param {() => Promise<any>} load @param {string} factory */
  const middleware = (load, factory) => async (req, res) => {
    try {
      const createHandler = (await load())[factory];
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const headers = Object.entries(req.headers).filter(([, v]) => typeof v === 'string');
      const request = new Request(`http://localhost${req.originalUrl ?? req.url}`, {
        method: req.method,
        headers,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      });
      const response = await createHandler({ env })(request);
      res.statusCode = response.status;
      response.headers.forEach((v, k) => res.setHeader(k, v));
      // pass streamed bodies (AI answers as SSE) through as they come
      if (response.body) {
        res.flushHeaders?.();
        for await (const chunk of response.body) res.write(Buffer.from(chunk));
      }
      res.end();
    } catch (e) {
      console.error(`[${factory}]`, e);
      res.statusCode = 500;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ error: 'failed' }));
    }
  };
  return {
    name: 'functions-locally',
    configResolved(config) {
      env = loadEnv(config.mode, config.root, '');
    },
    configureServer(server) {
      for (const [path, file, factory] of LOCAL_FUNCTIONS)
        server.middlewares.use(
          path,
          middleware(() => server.ssrLoadModule(`/${file}`), factory),
        );
    },
    configurePreviewServer(server) {
      for (const [path, file, factory] of LOCAL_FUNCTIONS) {
        const url = pathToFileURL(resolve(file)).href;
        server.middlewares.use(
          path,
          middleware(() => import(url), factory),
        );
      }
    },
  };
}

/** /version.json: the deployed build, polled by the open app (src/app/update-check.js). */
function buildInfo() {
  return {
    name: 'build-info',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({
          version: pkg.version,
          commit: commit(),
          dataVersion: DATA_VERSION,
        }),
      });
    },
  };
}

export default defineConfig({
  define: {
    // Netlify build context: production, branch-deploy (staging), deploy-preview; dev locally
    __DEPLOY_CONTEXT__: JSON.stringify(process.env.CONTEXT ?? 'dev'),
    __APP_COMMIT__: JSON.stringify(commit()),
    // Semantic Versioning (semver.org) from package.json, see src/app/build-label.js
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    target: 'es2022',
    sourcemap: true,
  },
  worker: {
    format: 'es',
  },
  plugins: [
    functionsLocally(),
    buildInfo(),
    VitePWA({
      // new versions install silently and take over on the next launch
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      manifest: {
        name: 'Hashi',
        short_name: 'Hashi',
        description:
          'Spaced repetition for Japanese, Polish and English, compatible with Anki decks.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#ffffff',
        theme_color: '#3a6ea5',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/icons/maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // app shell, chunks, the import worker and sql.js wasm: full offline use after first load
        globPatterns: ['**/*.{js,css,html,svg,png,wasm,webmanifest}'],
        // the Firebase chunk and the wasm exceed the 2 MB default
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        navigateFallback: '/index.html',
        // Firebase Auth helper pages are proxied by Netlify and must reach the network
        navigateFallbackDenylist: [/^\/__\//, /^\/api\//],
        cleanupOutdatedCaches: true,
        // push and notificationclick handlers for study reminders
        importScripts: ['/push-sw.js'],
      },
    }),
  ],
  test: {
    include: ['tests/**/*.test.js'],
    // emulator tests need `npm run test:emulator`
    exclude: ['tests/emulator/**', 'node_modules/**'],
    environment: 'node',
    // forked workers with jsdom sometimes miss vitest's startup timeout on Windows
    pool: 'threads',
  },
});
