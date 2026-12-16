import { defineConfig } from 'vitest/config';

// host fijo a 127.0.0.1 para no depender de que
// "localhost" resuelva (algunas VPN/DNS lo rompen).
export default defineConfig({
  server: { host: '127.0.0.1' },
  test: {
    include: ['tests/**/*.test.js'],
    environment: 'node',
    api: false,
  },
});
