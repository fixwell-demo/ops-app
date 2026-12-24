import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    // Made-up settings, so that the app counts as configured. Nothing listens there.
    env: {
      SUPABASE_URL: 'http://127.0.0.1:54321',
      SUPABASE_PUBLISHABLE_KEY: 'test-publishable-value',
    },
    include: [
      'src/**/*.test.ts',
      'scripts/**/*.test.ts',
      'deploy/**/*.test.ts',
      'supabase/functions/**/*.test.ts',
    ],
    exclude: ['e2e/**', 'node_modules/**'],
  },
});
