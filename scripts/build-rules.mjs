/**
 * Generate build/firestore.rules from firestore.rules.template.
 *
 *   node scripts/build-rules.mjs          build/firestore.rules from ALLOWED_UIDS in .env (deploy)
 *   node scripts/build-rules.mjs --any    build/firestore.emulator.rules for any signed-in user
 *                                         (emulator tests; separate file so it can never be deployed)
 *
 * ALLOWED_UIDS is a comma-separated list of Firebase Auth uids.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Minimal .env reader (KEY=value lines).
 * @param {string} path
 */
function readEnv(path) {
  if (!existsSync(path)) return {};
  /** @type {Record<string, string>} */
  const out = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

/**
 * @param {string} template
 * @param {string[] | 'any'} allowed
 */
export function buildRules(template, allowed) {
  let check;
  if (allowed === 'any') check = 'true';
  else {
    if (!allowed.length) {
      throw new Error('ALLOWED_UIDS is empty: add your uid to .env (see docs/SETUP-M3.md).');
    }
    for (const uid of allowed) {
      if (!/^[A-Za-z0-9]{10,128}$/.test(uid))
        throw new Error(`Invalid uid in ALLOWED_UIDS: "${uid}"`);
    }
    check = `request.auth.uid in [${allowed.map((u) => `'${u}'`).join(', ')}]`;
  }
  if (template.split('__ALLOWED_CHECK__').length !== 2) {
    throw new Error(
      'firestore.rules.template must contain the __ALLOWED_CHECK__ placeholder exactly once',
    );
  }
  return template.replace('__ALLOWED_CHECK__', check);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const any = process.argv.includes('--any');
  const env = { ...readEnv('.env'), ...process.env };
  const allowed = any
    ? 'any'
    : String(env.ALLOWED_UIDS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
  try {
    const rules = buildRules(readFileSync('firestore.rules.template', 'utf8'), allowed);
    mkdirSync('build', { recursive: true });
    const out = any ? 'build/firestore.emulator.rules' : 'build/firestore.rules';
    writeFileSync(out, rules);
    console.log(
      `${out} written (${any ? 'any signed-in user' : `${allowed.length} allowed uid(s)`})`,
    );
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
