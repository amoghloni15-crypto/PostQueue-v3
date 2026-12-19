import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    root: '.',
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 20000,
    server: {
      deps: {
        external: [/^node:/],
      },
    },
  },
});
