import { defineConfig } from 'vitest/config';

// Plain Vite config, no framework. `base: './'` keeps the build portable so it
// can later be served from any sub-path (e.g. inside the ENARA Next.js app).
export default defineConfig({
  base: './',
  server: { port: 5173, host: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 2500 },
  test: {
    include: ['tests/**/*.test.{ts,mjs}'],
    environment: 'node',
  },
});
