import { defineConfig } from 'vite';

// base './': every path in the build is relative, so the game runs from any folder
// (itch.io, a zip on a friend's server, a sub-page) and not only from the site root.
export default defineConfig({
  base: './',
});
