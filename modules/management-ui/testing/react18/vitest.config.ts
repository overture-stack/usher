import { createRequire } from 'node:module';
import { dirname } from 'node:path';

import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Every React import, from this package and from its dependencies, resolves to this package's React 18 copy
const requireFromHere = createRequire(import.meta.url);
const reactModules = [
	'react',
	'react-dom',
	'react-dom/client',
	'react-dom/server',
	'react/jsx-dev-runtime',
	'react/jsx-runtime',
];

const reactAliases = reactModules.map((moduleName) => ({
	find: new RegExp(`^${moduleName}$`),
	replacement: requireFromHere.resolve(moduleName),
}));

// Base UI reaches React through use-sync-external-store, and Testing Library through react-dom, both by
// CommonJS requires that skip the aliases above, so both resolve to this package's copies, which the
// package manager installed against React 18
const packageAliases = ['@base-ui/react', '@testing-library/react'].map((packageName) => ({
	find: new RegExp(`^${packageName.replace('/', '\\/')}(\\/.*)?$`),
	replacement: `${dirname(requireFromHere.resolve(`${packageName}/package.json`))}$1`,
}));

export default defineConfig({
	plugins: [react()],
	resolve: {
		alias: [...packageAliases, ...reactAliases],
	},
	test: {
		environment: 'jsdom',
		include: ['./*.test.tsx', '../../src/**/*.test.{ts,tsx}'],
		server: {
			deps: {
				inline: [/@base-ui/, /@testing-library/],
			},
		},
	},
});
