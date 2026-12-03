/**
 * sql.js for the main thread (export), loaded on first use. The wasm file is
 * precached by the service worker, so export also works offline.
 */
/** @type {Promise<any> | null} */
let sql = null;

export function loadSql() {
  sql ??= Promise.all([import('sql.js'), import('sql.js/dist/sql-wasm.wasm?url')]).then(
    ([{ default: initSqlJs }, { default: wasmUrl }]) => initSqlJs({ locateFile: () => wasmUrl }),
  );
  return sql;
}
