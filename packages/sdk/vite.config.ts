import { defineConfig } from 'vite'

// 단일 IIFE: dist/commenter.js, 전역 Commenter. 라이브러리 모드라 CSS(?inline)와 SVG는 번들 안에 문자열로 들어간다.
export default defineConfig({
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  build: {
    lib: { entry: 'src/main.tsx', name: 'Commenter', formats: ['iife'], fileName: () => 'commenter.js' },
    emptyOutDir: true,
  },
})
