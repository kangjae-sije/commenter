import { defineConfig } from 'vite'

const apiUrl = process.env.COMMENTER_API_URL

// 단일 IIFE: dist/commenter.js, 전역 Commenter. 라이브러리 모드라 CSS(?inline)와 SVG는 번들 안에 문자열로 들어간다.
// 운영 빌드는 COMMENTER_API_URL을 init의 기본 apiUrl로 굽는다. 없으면 기본값 없음(init이 오류를 남기고 아무것도 띄우지 않는다).
export default defineConfig({
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } },
  define: { __COMMENTER_API_URL__: apiUrl ? JSON.stringify(apiUrl) : 'undefined' },
  build: {
    lib: { entry: 'src/main.tsx', name: 'Commenter', formats: ['iife'], fileName: () => 'commenter.js' },
    emptyOutDir: true,
  },
})
