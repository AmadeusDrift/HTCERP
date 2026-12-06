import { readFileSync } from 'node:fs'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    {
      name: 'worker-binary-assets',
      enforce: 'pre',
      async resolveId(source, importer, options) {
        if (source.endsWith('.bin') || source.endsWith('.wasm')) {
          const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
          if (resolved?.id) return `${resolved.id}?worker-asset`
        }
        return null
      },
      load(id) {
        if (!id.endsWith('?worker-asset')) return null
        const clean = id.slice(0, -'?worker-asset'.length)
        if (clean.endsWith('.bin')) {
          const base64 = readFileSync(clean).toString('base64')
          return `const b = Buffer.from(${JSON.stringify(base64)}, 'base64'); export default b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);`
        }
        if (clean.endsWith('.wasm')) {
          const base64 = readFileSync(clean).toString('base64')
          return `const b = Buffer.from(${JSON.stringify(base64)}, 'base64'); export default new WebAssembly.Module(b);`
        }
        return null
      },
    },
  ],
  test: {
    include: ['**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/.local/**', '**/.wrangler/**'],
    server: {
      deps: {
        inline: [/@resvg\/resvg-wasm/],
      },
    },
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
