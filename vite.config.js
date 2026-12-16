import { defineConfig } from 'vite';

// One id per build: baked into the game and written to version.json, so a running game can
// spot that a newer version has gone live (src/core/UpdateCheck.js).
const BUILD_ID = new Date().toISOString();

// base './': every path in the build is relative, so the game runs from any folder
// (itch.io, a zip on a friend's server, a sub-page) and not only from the site root.
export default defineConfig({
  base: './',
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  plugins: [{
    name: 'version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD_ID }) });
    },
  }],
});
