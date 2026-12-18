import { fileURLToPath } from 'node:url';
import adapter from '@sveltejs/adapter-static';
import preprocess from 'svelte-preprocess';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  resolve: { alias: { $lib: fileURLToPath(new URL('./src/lib', import.meta.url)) } },
  plugins: [
    sveltekit({
      adapter: adapter({ fallback: '404.html' }),
      preprocess: [preprocess({ postcss: true, typescript: false })]
    })
  ],
  ssr: { noExternal: [/^@fortawesome\//, '@popperjs/core'] }
});
