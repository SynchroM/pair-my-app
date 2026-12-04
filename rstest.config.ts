import path from 'node:path';
import { defineConfig } from '@rstest/core';

export default defineConfig({
  testEnvironment: 'node',
  include: ['tests/**/*.test.ts'],
  exclude: ['tests/**/*.e2e.test.ts'],
  resolve: {
    alias: {
      '@pairmyapp/server': path.resolve(import.meta.dirname, 'server/src/index.ts'),
      '@pairmyapp/sdk': path.resolve(import.meta.dirname, 'sdk/src/index.ts'),
    },
  },
  output: {
    externals: ['better-sqlite3'],
  },
});
