import { resolve } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

import manifest from './package.json' with { type: 'json' };

const externalPackages = [...Object.keys(manifest.dependencies), ...Object.keys(manifest.peerDependencies)];

const isExternal = (id: string): boolean =>
	externalPackages.some((packageName) => id === packageName || id.startsWith(`${packageName}/`));

const config: ReturnType<typeof defineConfig> = defineConfig({
	build: {
		lib: {
			entry: resolve(import.meta.dirname, 'src/index.ts'),
			fileName: 'index',
			formats: ['es'],
		},
		rolldownOptions: {
			external: isExternal,
		},
	},
	plugins: [react()],
	test: {
		environment: 'jsdom',
		include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
	},
});

export default config;
