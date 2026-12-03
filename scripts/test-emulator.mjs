/**
 * Run tests/emulator/ against a Firestore emulator started directly from its jar.
 *
 * firebase emulators:exec was unreliable on Windows here (rules upload raced the
 * emulator start and failed runs left orphaned java processes on the port), so this
 * script owns the whole lifecycle: pick a free port, start the jar, wait until it
 * answers, upload build/firestore.emulator.rules, run vitest, always stop the jar.
 * Auth is not emulated: the tests sign in with mock user tokens.
 *
 * The jar is downloaded once by `firebase setup:emulators:firestore` if missing.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';

const PROJECT = 'demo-hashi';
const isWin = process.platform === 'win32';
const npx = isWin ? 'npx.cmd' : 'npx';

function findJar() {
  const dir = join(homedir(), '.cache', 'firebase', 'emulators');
  if (!existsSync(dir)) return null;
  const jars = readdirSync(dir)
    .filter((f) => /^cloud-firestore-emulator-v[\d.]+\.jar$/.test(f))
    .sort();
  return jars.length ? join(dir, jars[jars.length - 1]) : null;
}

/** @returns {Promise<number>} */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (srv.address());
      srv.close(() => resolve(port));
    });
  });
}

/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @param {string} url @param {number} timeoutMs */
async function waitFor(url, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not up yet
    }
    await sleep(300);
  }
  throw new Error(`Emulator did not answer at ${url} within ${timeoutMs / 1000}s`);
}

let jar = findJar();
if (!jar) {
  console.log('Downloading the Firestore emulator…');
  spawnSync(npx, ['firebase', 'setup:emulators:firestore'], { stdio: 'inherit', shell: isWin });
  jar = findJar();
  if (!jar) throw new Error('Firestore emulator jar not found after download');
}

spawnSync(process.execPath, ['scripts/build-rules.mjs', '--any'], { stdio: 'inherit' });
const port = await freePort();
const java = spawn('java', ['-jar', jar, '--host', '127.0.0.1', '--port', String(port)], {
  stdio: ['ignore', 'ignore', 'pipe'],
});
let javaErr = '';
java.stderr.on('data', (d) => (javaErr += d));

const stop = () => {
  if (java.exitCode !== null) return;
  if (isWin) spawnSync('taskkill', ['/pid', String(java.pid), '/T', '/F'], { stdio: 'ignore' });
  else java.kill('SIGTERM');
};
process.on('exit', stop);
process.on('SIGINT', () => process.exit(130));

let code = 1;
try {
  const base = `http://127.0.0.1:${port}`;
  await waitFor(`${base}/`, 60_000);
  const rules = readFileSync('build/firestore.emulator.rules', 'utf8');
  const res = await fetch(`${base}/emulator/v1/projects/${PROJECT}:securityRules`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: rules }] } }),
  });
  if (!res.ok) throw new Error(`Uploading rules failed: ${res.status} ${await res.text()}`);
  console.log(`Firestore emulator on port ${port}, rules loaded.`);
  const vitest = spawnSync(npx, ['vitest', 'run', '--config', 'vitest.emulator.config.js'], {
    stdio: 'inherit',
    shell: isWin,
    env: { ...process.env, FIRESTORE_EMULATOR_PORT: String(port) },
  });
  code = vitest.status ?? 1;
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  if (javaErr) console.error(javaErr.slice(-2000));
} finally {
  stop();
}
process.exit(code);
