import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  optimizeDeps: { include: ['maplibre-gl'] },
  server: {
    // Local development: the SPA calls /api on its own origin, so proxy it to
    // the API started by `npm run dev:api` (8080 by default).
    proxy: {
      '/api': { target: 'http://127.0.0.1:8080', changeOrigin: true },
    },
  },
})
