import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { atlasAliases } from './vite/atlasAliases.mts';

const root = import.meta.dirname;

/** The web page players open to join an online session; deployed to GitHub Pages (pages.yml). */
export default defineConfig({
  root: 'online-client',
  base: './',
  plugins: [react()],
  resolve: {
    alias: [
      ...atlasAliases,
      // Resolve React & lucide-react from Connect's node_modules when importing Atlas's shared TableLogPanel.
      { find: 'react', replacement: path.join(root, 'node_modules/react') },
      { find: 'react-dom', replacement: path.join(root, 'node_modules/react-dom') },
      { find: 'lucide-react', replacement: path.join(root, 'node_modules/lucide-react') },
    ],
  },
  build: {
    outDir: '../dist-page',
    emptyOutDir: true,
    // The 3D dice chunk (three.js and Atlas's dice) loads only with the player's first thrown roll.
    chunkSizeWarningLimit: 700,
  },
});
