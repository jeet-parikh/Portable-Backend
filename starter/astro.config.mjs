import { defineConfig } from 'astro/config';

// Static output: the site is plain files, so any host can serve it.
export default defineConfig({
  output: 'static',
  build: { format: 'directory' },
});
