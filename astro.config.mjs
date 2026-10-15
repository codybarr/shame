import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';

export default defineConfig({
  output: 'server',
  // Shell clients have no Origin header. Mutation endpoints require a bearer UUID,
  // never cookies, so cross-site forms cannot authenticate them.
  security: { checkOrigin: false },
  adapter: cloudflare({ imageService: 'compile' }),
  devToolbar: { enabled: false },
  vite: { build: { assetsInlineLimit: 0 } },
});
