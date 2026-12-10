import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * Give every build its own service-worker cache namespace. The SW source lives
 * in public/ and cannot know the deploy timestamp; closeBundle rewrites the
 * placeholder after the static files have been copied into dist.
 */
function stampServiceWorker() {
  return {
    name: 'gfloge-stamp-service-worker',
    apply: 'build' as const,
    closeBundle() {
      const file = fileURLToPath(new URL('./dist/sw.js', import.meta.url))
      try {
        const source = readFileSync(file, 'utf8')
        writeFileSync(file, source.replace('__GF_BUILD__', String(Date.now())), 'utf8')
      } catch {
        // A dry build without a copied SW should not fail the app build.
      }
    },
  }
}

export default defineConfig({
  plugins: [react(), stampServiceWorker()],
  optimizeDeps: { include: ['maplibre-gl'] },
  server: {
    // Local development: the SPA calls /api on its own origin, so proxy it to
    // the API started by `npm run dev:api` (8080 by default).
    proxy: {
      '/api': { target: 'http://127.0.0.1:8080', changeOrigin: true },
    },
  },
})
