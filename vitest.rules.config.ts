import { defineConfig } from 'vitest/config'

// Firestore Security Rules tests. Run with `npm run test:rules`,
// which starts the Firestore emulator before Vitest.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['rules-tests/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 60000,
    fileParallelism: false,
  },
})
