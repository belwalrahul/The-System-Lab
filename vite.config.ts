import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// A relative base lets the same build work on GitHub Pages, a custom domain or a local folder.
export default defineConfig({ base: './', plugins: [react()] })
