import { defaultClientConditions, defineConfig } from 'vite'

// https://vitejs.dev/config/
export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      // Vite does not need to watch the Rust source tree — Tauri CLI handles that
      ignored: ['**/app/**'],
    },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
  resolve: {
    // The Markdown pipeline also runs in the render worker, which has no DOM.
    // Prefer a package's `worker` build over its `browser` build: the browser
    // build of decode-named-character-reference calls document.createElement
    // when it loads, which kills the worker. Worker builds run in the window too.
    conditions: ['worker', ...defaultClientConditions],
  },
  build: {
    // Target the WebView engine for each platform:
    // - Windows: WebView2 (Chromium-based, Chrome 105+)
    // - macOS/Linux: WebKit (Safari 13+)
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome105' : 'safari13',
    minify: process.env.TAURI_ENV_DEBUG ? false : 'oxc',
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
    // Chunks are served from the local filesystem in the Tauri WebView —
    // the 500 kB web-app threshold is not meaningful for a desktop app.
    chunkSizeWarningLimit: 4096,
  },
})
