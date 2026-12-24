import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron/simple'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'

const rootDir = fileURLToPath(new URL('.', import.meta.url))

const alias = {
  '@core': fileURLToPath(new URL('./src/core', import.meta.url)),
  '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)),
}

/**
 * The renderer's Content-Security-Policy lives in src/renderer/index.html and
 * ships exactly as written. The dev server needs two things the build does not:
 * React refresh's preamble is an inline script, and HMR talks to the dev server
 * over a websocket. Only those two are loosened, only under `vite` serve, and
 * both stay on localhost. Fonts, styles and images stay as strict as the build.
 */
function devServerPolicy(): Plugin {
  return {
    name: 'harnes-dev-csp',
    apply: 'serve',
    transformIndexHtml: {
      order: 'pre',
      handler: (html) => html
        .replace("script-src 'self';", "script-src 'self' 'unsafe-inline';")
        .replace("connect-src 'self';", "connect-src 'self' ws://localhost:* ws://127.0.0.1:*;"),
    },
  }
}

/**
 * Each bundled font's OFL licence goes into the package beside the fonts: Vite
 * hashes the .woff2 files into assets/, and the licence has to travel with them.
 * Lands at dist/renderer/fonts/<family>/OFL.txt.
 */
function fontLicences(): Plugin {
  const dir = fileURLToPath(new URL('./src/renderer/fonts', import.meta.url))
  return {
    name: 'harnes-font-licences',
    apply: 'build',
    generateBundle() {
      for (const family of fs.readdirSync(dir)) {
        const licence = path.join(dir, family, 'OFL.txt')
        if (!fs.existsSync(licence)) continue
        this.emitFile({ type: 'asset', fileName: `fonts/${family}/OFL.txt`, source: fs.readFileSync(licence, 'utf8') })
      }
    },
  }
}

/** The About window's page runs no script, so the version is written into it here: package.json's, as in app.getVersion(). */
function aboutVersion(): Plugin {
  const { version } = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as { version: string }
  return { name: 'harnes-about-version', transformIndexHtml: (html) => html.replace('%HARNES_VERSION%', version) }
}

export default defineConfig({
  root: 'src/renderer',
  resolve: { alias },
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
    rollupOptions: { input: { index: path.join(rootDir, 'src/renderer/index.html'), about: path.join(rootDir, 'src/renderer/about.html') } },
  },
  plugins: [
    devServerPolicy(),
    fontLicences(),
    aboutVersion(),
    react(),
    electron({
      main: {
        // The starter decides whose turn it is, then loads src/main/index.ts (main/boot).
        // questPrepare is the quest database's worker, loaded by path beside index.js.
        entry: { index: path.join(rootDir, 'src/main/boot.ts'), questPrepare: path.join(rootDir, 'src/main/questPrepare.ts') },
        vite: {
          resolve: { alias },
          // node20 is what Electron 33 runs. The browser default refuses the starter's top-level await, which holds Electron's ready until the app has loaded.
          build: { target: 'node20', outDir: path.join(rootDir, 'dist-electron/main'), rollupOptions: { external: ['electron', 'node-pty'] } },
        },
      },
      preload: {
        input: path.join(rootDir, 'src/main/preload.ts'),
        vite: {
          resolve: { alias },
          build: { outDir: path.join(rootDir, 'dist-electron/preload'), rollupOptions: { external: ['electron'] } },
        },
      },
    }),
  ],
})
