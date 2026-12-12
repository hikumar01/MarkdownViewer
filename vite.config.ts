import { defaultClientConditions, defineConfig } from 'vite'

export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Tauri CLI watches the Rust sources.
      ignored: ['**/app/**'],
    },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  resolve: {
    // The Markdown pipeline also runs in a DOM-less worker. The `browser` build of
    // decode-named-character-reference touches `document` on load, killing the worker.
    conditions: ['worker', ...defaultClientConditions],
  },
  build: {
    // WebView2 (Chromium 105+) on Windows; WebKit (Safari 13+) on macOS/Linux.
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari13',
    minify: process.env.TAURI_ENV_DEBUG ? false : 'oxc',
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
    // Chunks load from local disk; the web-oriented 500 kB warning doesn't apply.
    chunkSizeWarningLimit: 4096,
  },
})
