import { defineConfig } from 'vite'

// 콘솔용 IIFE 한 파일: dist/anchor.console.js, 전역 CommenterAnchor. workspace 소비자는 src를 직접 쓴다.
export default defineConfig({
  build: {
    lib: { entry: 'src/console.ts', name: 'CommenterAnchor', formats: ['iife'], fileName: () => 'anchor.console.js' },
    emptyOutDir: true,
  },
})
