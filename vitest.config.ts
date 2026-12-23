import fs from 'node:fs'
import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  resolve: {
    alias: {
      '@core': fileURLToPath(new URL('./src/core', import.meta.url)),
      '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)),
    },
  },
  // scripts/check-removal.mjs links node_modules into its copy, and a file read as text (`?raw`) is
  // refused outside the project: the real folder is allowed by name.
  server: { fs: { allow: [fileURLToPath(new URL('.', import.meta.url)), fs.realpathSync(fileURLToPath(new URL('./node_modules', import.meta.url)))] } },
  test: {
    globals: true,
    environment: 'node',
    // Some tests start real processes, and a shared CI machine is slow.
    testTimeout: 30_000,
    include: ['test/**/*.test.ts', 'src/features/**/*.test.ts'],
    coverage: { provider: 'v8', include: ['src/core/**', 'src/shared/**'], reporter: ['text-summary'] },
  },
})
