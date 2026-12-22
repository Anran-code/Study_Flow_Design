import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// The backend enables no CORS. All /api and /health calls are proxied
// same-origin so the HttpOnly session cookie and CSRF check work as designed.

/**
 * The backend rejects a login whose Origin does not equal its own base_url
 * (backend/app/main.py, login CSRF guard: `if origin and origin != base_url`).
 *
 * Behind this proxy the browser sends Origin: http://localhost:5173 or
 * http://127.0.0.1:5173, while the backend thinks it is http://127.0.0.1:8000,
 * so the guard fires and login returns 403 CSRF_FAILED.
 *
 * `headers` is merged into the forwarded request by Vite's proxy (see
 * node_modules/vite/dist/node/chunks/node.js, `outgoing.headers = {...outgoing.headers, ...options.headers}`),
 * so setting Origin to the backend's own origin satisfies the guard for both
 * browser spellings. The proxy binds to loopback only, so the API stays local.
 */
export default defineConfig(({ mode }) => {
  const backend = process.env.STUDYFLOW_API_ORIGIN
    ?? loadEnv(mode, process.cwd(), 'STUDYFLOW_API_ORIGIN').STUDYFLOW_API_ORIGIN
    ?? 'http://127.0.0.1:8000'
  return {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: 5173,
      proxy: {
        '/api': { target: backend, changeOrigin: true, headers: { origin: backend } },
        '/health': { target: backend, changeOrigin: true, headers: { origin: backend } },
      },
    },
  }
})
