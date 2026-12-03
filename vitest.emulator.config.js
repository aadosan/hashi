import { defineConfig } from 'vitest/config';

// Tests against the Firebase emulators. Run with `npm run test:emulator`
// (firebase emulators:exec starts Auth + Firestore with the demo project).
export default defineConfig({
  test: {
    include: ['tests/emulator/**/*.test.js'],
    environment: 'node',
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
