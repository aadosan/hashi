/**
 * .apkg import service: parse in a worker, plan with core/apkg/plan.js, write in
 * batches, store media locally. Not part of the undo history.
 */
import { planImport } from '../core/apkg/plan.js';

/** @typedef {import('./collection.js').CollectionService} CollectionService */
/** @typedef {import('../storage/media-store.js').MediaStore} MediaStore */
/** @typedef {import('../core/apkg/plan.js').ImportOptions} ImportOptions */
/** @typedef {import('../core/apkg/plan.js').ImportSummary} ImportSummary */
/** @typedef {import('../storage/interface.js').WriteOp} WriteOp */

/** Max operations per write (Firestore batch limit, SPEC §9.1). */
export const BATCH_SIZE = 500;

/**
 * @typedef {(p: {phase: 'parse' | 'plan' | 'write' | 'media', fraction: number, detail?: string}) => void} ProgressFn
 */

/**
 * Parse a package in the worker. Media chunks are passed to `onMedia` as they arrive.
 * @param {ArrayBuffer} bytes
 * @param {ProgressFn} onProgress
 * @param {(items: {name: string, sha1: string, data: Uint8Array}[], done: number, total: number) => Promise<void>} onMedia
 * @returns {Promise<{pkg: import('../core/apkg/read.js').AnkiPackage, mediaDone: Promise<void>}>}
 */
function parseInWorker(bytes, onProgress, onMedia) {
  const worker = new Worker(new URL('../workers/apkg-import.worker.js', import.meta.url), {
    type: 'module',
  });
  return new Promise((resolveParsed, rejectParsed) => {
    /** @type {(v?: any) => void} */
    let resolveMedia = () => {};
    /** @type {(e: any) => void} */
    let rejectMedia = () => {};
    const mediaDone = new Promise((res, rej) => {
      resolveMedia = res;
      rejectMedia = rej;
    });
    let chain = Promise.resolve();
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress')
        onProgress({ phase: 'parse', fraction: m.fraction, detail: m.step });
      else if (m.type === 'parsed') {
        resolveParsed({ pkg: { ...m.pkg, readMedia: async () => null }, mediaDone });
      } else if (m.type === 'media') {
        // store chunks in order; finish when the last one is written
        chain = chain.then(() => onMedia(m.items, m.done, m.total));
        if (m.finished) {
          chain.then(resolveMedia, rejectMedia).finally(() => worker.terminate());
        }
      } else if (m.type === 'error') {
        const err = new Error(m.message);
        rejectParsed(err);
        rejectMedia(err);
        worker.terminate();
      }
    };
    worker.onerror = (e) => {
      const err = new Error(e.message || 'Import worker failed');
      rejectParsed(err);
      rejectMedia(err);
      worker.terminate();
    };
    worker.postMessage({ type: 'parse', bytes }, [bytes]);
  });
}

/**
 * Write operations for a plan, dependencies first: presets, decks, note types,
 * notes, cards, then replaced note types.
 * @param {import('../core/apkg/plan.js').ImportPlan} plan
 * @returns {WriteOp[]}
 */
export function planOps(plan) {
  /** @type {WriteOp[]} */
  const ops = [];
  const { decks, deckConfigs, noteTypes, notes, cards } = plan.puts;
  for (const doc of deckConfigs) ops.push({ type: 'put', collection: 'deckConfigs', doc });
  for (const doc of decks) ops.push({ type: 'put', collection: 'decks', doc });
  for (const doc of noteTypes) ops.push({ type: 'put', collection: 'noteTypes', doc });
  for (const doc of notes) ops.push({ type: 'put', collection: 'notes', doc });
  for (const doc of cards) ops.push({ type: 'put', collection: 'cards', doc });
  for (const id of plan.deletes.noteTypes)
    ops.push({ type: 'delete', collection: 'noteTypes', id });
  return ops;
}

/**
 * Write ops in batches of BATCH_SIZE, stopping before the daily write budget is
 * exceeded (SPEC §9.1). Storages without a write counter (IndexedDB) have no budget.
 * @param {CollectionService} col
 * @param {WriteOp[]} ops
 * @param {number} budget  daily writes allowed
 * @param {(written: number) => void} onBatch
 * @returns {Promise<WriteOp[]>} ops that were not written (empty when done)
 */
export async function writeWithinBudget(col, ops, budget, onBatch) {
  const counter = /** @type {any} */ (col.storage).writesToday;
  let i = 0;
  while (i < ops.length) {
    const available = typeof counter === 'function' ? budget - counter() : Infinity;
    const size = Math.min(BATCH_SIZE, ops.length - i, available);
    if (size <= 0) break;
    await col.storage.write(ops.slice(i, i + size));
    i += size;
    onBatch(i);
  }
  return ops.slice(i);
}

/**
 * @typedef {ImportSummary & {paused?: {remaining: number, total: number}}} ImportResult
 */

/**
 * Import a package file. When the daily write budget runs out, the remaining
 * writes are saved as a checkpoint and the result says so (resume with resumeImport).
 * @param {CollectionService} col
 * @param {MediaStore} media
 * @param {ArrayBuffer} bytes
 * @param {ImportOptions} options
 * @param {ProgressFn} onProgress
 * @param {{fileName?: string, checkpoints?: import('../storage/checkpoint-store.js').CheckpointStore, parse?: typeof parseInWorker}} [extra]
 * @returns {Promise<ImportResult>}
 */
export async function importApkg(col, media, bytes, options, onProgress, extra = {}) {
  const parse = extra.parse ?? parseInWorker;
  const { pkg, mediaDone } = await parse(bytes, onProgress, async (items, done, total) => {
    await media.putMany(items);
    onProgress({ phase: 'media', fraction: total ? done / total : 1, detail: `${done}/${total}` });
  });
  onProgress({ phase: 'plan', fraction: 0 });
  const [existing, settings] = await Promise.all([col.snapshot(), col.getSettings()]);
  const plan = planImport(
    pkg,
    {
      decks: existing.decks,
      deckConfigs: existing.configs,
      noteTypes: existing.noteTypes,
      notes: existing.notes,
      cards: existing.cards,
    },
    options,
    { nowReal: col.now(), periods: settings.freezePeriods, nextId: col.nextId },
  );
  onProgress({ phase: 'plan', fraction: 1 });
  const ops = planOps(plan);
  const rest = await writeWithinBudget(col, ops, settings.importWriteBudget, (n) =>
    onProgress({ phase: 'write', fraction: n / ops.length }),
  );
  await mediaDone;
  col.undo.clear(); // earlier undo entries may refer to documents the import replaced
  if (rest.length && extra.checkpoints) {
    await extra.checkpoints.save({
      id: 'import',
      fileName: extra.fileName ?? '',
      ops: rest,
      total: ops.length,
      summary: plan.summary,
      createdAt: col.now(),
    });
    return { ...plan.summary, paused: { remaining: rest.length, total: ops.length } };
  }
  return plan.summary;
}

/**
 * Continue a paused import as far as today's budget allows.
 * @param {CollectionService} col
 * @param {import('../storage/checkpoint-store.js').CheckpointStore} checkpoints
 * @param {ProgressFn} onProgress
 * @returns {Promise<ImportResult | null>} null when there is nothing to resume
 */
export async function resumeImport(col, checkpoints, onProgress) {
  const cp = await checkpoints.get();
  if (!cp) return null;
  const settings = await col.getSettings();
  const done = cp.total - cp.ops.length;
  const rest = await writeWithinBudget(col, cp.ops, settings.importWriteBudget, (n) =>
    onProgress({ phase: 'write', fraction: (done + n) / cp.total }),
  );
  if (rest.length) {
    await checkpoints.save({ ...cp, ops: rest });
    return { ...cp.summary, paused: { remaining: rest.length, total: cp.total } };
  }
  await checkpoints.clear();
  return cp.summary;
}
