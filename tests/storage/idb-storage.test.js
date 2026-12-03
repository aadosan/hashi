import 'fake-indexeddb/auto';
import { createIdbStorage } from '../../src/storage/idb/idb-storage.js';
import { runStorageContract } from './contract.js';

let n = 0;
runStorageContract('IndexedDB', () => createIdbStorage(`test-${Date.now()}-${n++}`));
