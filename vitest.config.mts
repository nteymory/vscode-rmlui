import { defineConfig } from 'vitest/config';

export default defineConfig({
    cacheDir: process.env.CODEX_BUILD_CACHE,
    test: {
        include: ['test/**/*.test.ts'],
    },
});
