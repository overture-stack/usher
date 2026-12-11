import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Finding } from './packed-package.ts';

const MANAGEMENT_UI = '@overture-stack/usher-management-ui';

// The oldest host the peer range admits: React 18's types, and TypeScript before 5.1, which accepts a
// component as JSX only when it returns JSX.Element or null. Each is pinned, so a run checks the same host.
const HOST_PACKAGES = ['typescript@5.0.4', '@types/react@18.3.31', '@types/react-dom@18.3.7'] as const;

/** One way a host compiles against the packed package, each a finding of its own. */
export type HostCase = {
	/** What a pass shows the host can do. */
	description: string;

	/** The compiler's module resolution for the case. */
	moduleResolution: 'bundler' | 'node';

	rule: string;
};

/**
 * The host cases: resolving the package's types under the `node` resolution, which ignores `exports`,
 * and using each component as JSX under React 18's types, resolved through `exports`.
 */
export const HOST_CASES: readonly HostCase[] = [
	{
		description: `a host on "moduleResolution": "node" finds ${MANAGEMENT_UI}'s types`,
		moduleResolution: 'node',
		rule: 'host-types-resolve-under-node',
	},
	{
		description: `a host on React 18's types and TypeScript 5.0 uses each of ${MANAGEMENT_UI}'s components as JSX`,
		moduleResolution: 'bundler',
		rule: 'host-jsx-under-react-18',
	},
];

// A host's page using every exported component, compiled by each case.
const HOST_PAGE = `import {
	ManagementUiProvider,
	ResourceGrantsScreen,
	ResourcesScreen,
	type ManagementHost,
} from '${MANAGEMENT_UI}';

const host: ManagementHost = {
	request: async () => ({ body: undefined, header: () => null, status: 204 }),
	stepUp: async () => 'abandoned',
};

// Each return type is a real element type, never an any left by an import the host cannot resolve.
// @ts-expect-error a number is no element
export const providerReturn: ReturnType<typeof ManagementUiProvider> = 0;
// @ts-expect-error a number is no element
export const resourcesReturn: ReturnType<typeof ResourcesScreen> = 0;
// @ts-expect-error a number is no element
export const grantsReturn: ReturnType<typeof ResourceGrantsScreen> = 0;

export const page = (
	<ManagementUiProvider host={host} roles={[]}>
		<ResourcesScreen resourceHref={(externalId) => '/manage/' + externalId} />
		<ResourceGrantsScreen externalId="STUDY-A1" resourcesHref="/manage" />
	</ManagementUiProvider>
);
`;

const tsconfigOf = ({ moduleResolution }: HostCase): string =>
	`${JSON.stringify(
		{
			compilerOptions: {
				jsx: 'react-jsx',
				lib: ['es2022', 'dom'],
				module: moduleResolution === 'node' ? 'commonjs' : 'esnext',
				moduleResolution,
				noEmit: true,
				skipLibCheck: true,
				strict: true,
				target: 'es2022',
			},
			files: ['page.tsx'],
		},
		null,
		'\t',
	)}\n`;

/**
 * The compiler's first errors, at most three, as one line each.
 *
 * @param output what the compiler printed.
 */
export const compilerErrorsOf = (output: string): readonly string[] =>
	output
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => /error TS\d+:/.test(line))
		.slice(0, 3);

/**
 * A case's finding from the compiler's run: a pass when it compiled, else a failure quoting its first
 * errors.
 *
 * @param hostCase the case.
 * @param compiled whether the compiler exited cleanly.
 * @param output what the compiler printed.
 */
export const hostFindingOf = (hostCase: HostCase, compiled: boolean, output: string): Finding =>
	compiled
		? { level: 'pass', message: hostCase.description, rule: hostCase.rule }
		: {
				level: 'fail',
				message: `${hostCase.description} fails: ${compilerErrorsOf(output).join('; ') || 'the compiler gave no error line'}`,
				rule: hostCase.rule,
			};

const reasonOf = (error: unknown): string => {
	const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr).trim() : '';
	const firstLine = stderr.split('\n').find((line) => line.trim() !== '') ?? '';
	const message = error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error);

	return firstLine === '' ? message : firstLine;
};

const outputOf = (error: unknown): string => (error instanceof Error && 'stdout' in error ? String(error.stdout) : '');

/**
 * Installs the packed management UI into a throwaway host with the oldest TypeScript and React types
 * its peer range admits, then compiles a page using every component under each host case, one finding
 * for each. Peers are not installed (`--legacy-peer-deps`), since only their types are compiled
 * against. The directory is removed whether or not the check passes.
 *
 * @param tarball the packed management UI's path.
 */
export const hostTypeFindings = (tarball: string): readonly Finding[] => {
	const directory = mkdtempSync(join(tmpdir(), 'usher-check-pack-host-'));

	try {
		writeFileSync(join(directory, 'package.json'), '{ "private": true }\n');
		writeFileSync(join(directory, 'page.tsx'), HOST_PAGE);
		execFileSync(
			'npm',
			[
				'install',
				'--ignore-scripts',
				'--legacy-peer-deps',
				'--no-audit',
				'--no-fund',
				'--no-save',
				'--prefer-offline',
				tarball,
				...HOST_PACKAGES,
			],
			{ cwd: directory, stdio: ['ignore', 'ignore', 'pipe'] },
		);

		return HOST_CASES.map((hostCase) => {
			const tsconfig = `tsconfig.${hostCase.rule}.json`;
			writeFileSync(join(directory, tsconfig), tsconfigOf(hostCase));
			try {
				execFileSync(join(directory, 'node_modules', '.bin', 'tsc'), ['--project', tsconfig], {
					cwd: directory,
					encoding: 'utf8',
					stdio: ['ignore', 'pipe', 'pipe'],
				});
				return hostFindingOf(hostCase, true, '');
			} catch (error) {
				return hostFindingOf(hostCase, false, outputOf(error));
			}
		});
	} catch (error) {
		return HOST_CASES.map(({ rule }) => ({
			level: 'fail' as const,
			message: `the packed management UI was not installed into a host: ${reasonOf(error)}`,
			rule,
		}));
	} finally {
		rmSync(directory, { force: true, recursive: true });
	}
};
