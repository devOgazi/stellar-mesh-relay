import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

function precacheServiceWorkerPlugin(): Plugin {
  return {
    name: 'stellarmesh-precache-sw',
    apply: 'build',
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist');
      const swPath = path.join(distDir, 'sw.js');
      if (!fs.existsSync(swPath)) return;

      const assetsDir = path.join(distDir, 'assets');
      const assetFiles = fs.existsSync(assetsDir)
        ? fs
            .readdirSync(assetsDir)
            .filter((f) => !f.endsWith('.map'))
            .map((f) => `/assets/${f}`)
        : [];

      const precacheAssets = ['/', '/index.html', '/manifest.json', ...assetFiles].sort();
      const digest = crypto
        .createHash('sha256')
        .update(precacheAssets.join('|'))
        .digest('hex')
        .slice(0, 8);
      const cacheName = `stellarmesh-pwa-${digest}`;

      let swSource = fs.readFileSync(swPath, 'utf8');
      swSource = swSource
        .replace(/__SW_CACHE_NAME__/g, cacheName)
        .replace(
          /const PRECACHE_ASSETS = \[[^\]]*\];/,
          `const PRECACHE_ASSETS = ${JSON.stringify(precacheAssets)};`
        );
      fs.writeFileSync(swPath, swSource, 'utf8');
    },
  };
}

export default defineConfig({
  plugins: [
    react(),
    nodePolyfills({
      include: ['buffer', 'crypto', 'stream', 'util', 'events', 'process'],
      globals: {
        Buffer: true,
        global: true,
        process: true,
      },
    }),
    precacheServiceWorkerPlugin(),
  ],
  server: {
    port: 5173,
  },
});
