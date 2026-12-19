import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const lucideLicense = readFileSync(new URL('LICENSE', import.meta.resolve('lucide-react/package.json')), 'utf8').trim()

export default defineConfig({
  build: {
    rolldownOptions: {
      input: { app: fileURLToPath(new URL('index.html', import.meta.url)), slides: fileURLToPath(new URL('slides.html', import.meta.url)) },
      output: { postBanner: '/*!\n' + lucideLicense + '\n*/' },
    },
  },
  plugins: [react(), tailwindcss()],
})
