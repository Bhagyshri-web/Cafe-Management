import { defineConfig } from 'vite'
export default defineConfig({
  server: { host: 'localhost', strictPort: true, proxy: { '/api': 'http://localhost:3000' } },
})
