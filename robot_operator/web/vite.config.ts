// Copyright 2026 Wimble Robotics
// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from 'vite';

// Relative base: the adapter serves the app from its own root.
// Stable file names (no content hash): colcon --symlink-install links each
// built file into install/, and hashed names left dangling links behind on
// every rebuild. The server revalidates instead (webserver.py).
export default defineConfig({
  base: './',
  build: {
    target: 'safari16',
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        entryFileNames: 'assets/app.js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
});
