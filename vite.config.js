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
