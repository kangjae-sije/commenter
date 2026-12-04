import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

// Read-only serving of sibling package bundles (dev + preview). 404 when not built yet.
const FILES: Record<string, string> = {
  '/anchor.console.js': resolve(import.meta.dirname, '../../packages/anchor/dist/anchor.console.js'),
  '/commenter.js': resolve(import.meta.dirname, '../../packages/sdk/dist/commenter.js'),
}

const serveBuilt = (): Plugin => {
  const mw = (req: { url?: string }, res: any, next: () => void) => {
    const file = FILES[(req.url ?? '').split('?')[0] ?? '']
    if (!file) return next()
    if (!existsSync(file)) {
      res.statusCode = 404
      return res.end(`not built: ${file}`)
    }
    res.setHeader('content-type', 'text/javascript')
    res.setHeader('cache-control', 'no-store')
    res.end(readFileSync(file))
  }
  return {
    name: 'serve-built',
    configureServer: (s) => void s.middlewares.use(mw),
    configurePreviewServer: (s) => void s.middlewares.use(mw),
  }
}

export default defineConfig({ plugins: [serveBuilt()], server: { port: 5173 } })
