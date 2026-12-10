import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The backend enables no CORS. All /api and /health calls are proxied
// same-origin so the HttpOnly session cookie and CSRF check work as designed.
const backend = process.env.STUDYFLOW_API_ORIGIN ?? 'http://127.0.0.1:8000'

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': { target: backend, changeOrigin: false },
      '/health': { target: backend, changeOrigin: false },
    },
  },
})
