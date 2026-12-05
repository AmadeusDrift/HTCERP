import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: {
    include: ['**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/.local/**', '**/.wrangler/**'],
    maxWorkers: 6,
    testTimeout: 20_000,
    env: {
      HTTP_PROXY: '',
      HTTPS_PROXY: '',
      http_proxy: '',
      https_proxy: '',
      NO_PROXY: '127.0.0.1,localhost,::1',
    },
  },
})
