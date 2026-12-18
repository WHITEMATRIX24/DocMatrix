import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { validateFrontendApiRouting } from './src/config/apiRouting.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function apiRoutingGuardPlugin() {
  return {
    name: 'docmatrix-api-routing-guard',
    configResolved(config) {
      let vercelConfig = null;
      const vercelPath = path.resolve(__dirname, 'vercel.json');
      if (fs.existsSync(vercelPath)) {
        vercelConfig = JSON.parse(fs.readFileSync(vercelPath, 'utf8'));
      }
      const res = validateFrontendApiRouting({
        command: config.command,
        mode: config.mode,
        env: process.env,
        vercelConfig,
      });
      for (const warn of res.warnings) {
        config.logger.warn(`[docmatrix-api-routing] ${warn}`);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), apiRoutingGuardPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src')
    }
  },
  server: {
    fs: {
      // node_modules may be a junction/symlink to another folder; Vite checks the real path.
      allow: [__dirname, ...(fs.existsSync(path.resolve(__dirname, 'node_modules'))
        ? [fs.realpathSync(path.resolve(__dirname, 'node_modules'))] : [])],
    },
  },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'vendor-react', test: /node_modules[\\/](react|react-dom|react-router)/, priority: 30 },
            { name: 'vendor-three', test: /node_modules[\\/]three/, priority: 25, maxSize: 350000 },
            { name: 'vendor-pdf', test: /node_modules[\\/](jspdf|pdfjs-dist|html2canvas)/, priority: 20, maxSize: 400000 },
            { name: 'vendor-icons', test: /node_modules[\\/]lucide-react/, priority: 15 },
            { name: 'vendor-i18n', test: /node_modules[\\/](i18next|react-i18next)/, priority: 15 },
            { name: 'vendor-fonts', test: /node_modules[\\/]@fontsource/, priority: 15, maxSize: 350000 },
            { name: 'clinic-store', test: /src[\\/]services[\\/]clinicStore/, priority: 10 },
            { name: 'vendor-misc', test: /node_modules/, priority: 5, maxSize: 350000 },
          ],
        },
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./tests/setup.js'],
    // backend/ has its own Jest + NestJS test setup
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      // Local verification artifacts can contain separate checkouts and dependencies.
      '**/.verification/**',
      'backend/**',
      '_import_staff_web/**',
      'audit-*/**'
    ],
    testTimeout: 15000
  }
})
