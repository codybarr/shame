import { defineConfig } from 'astro/config';
import cloudflare from '@astrojs/cloudflare';

export default defineConfig({
  output: 'server',
  // Shell clients have no Origin header. Mutations require an SSH signature or a
  // bearer session ID, never cookies, so cross-site forms cannot authenticate them.
  security: { checkOrigin: false },
  adapter: cloudflare({ imageService: 'compile' }),
  devToolbar: { enabled: false },
  vite: { build: { assetsInlineLimit: 0 } },
});
