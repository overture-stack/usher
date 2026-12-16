import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, suite, test } from 'node:test';

import { StartRefusal } from '../failures/index.js';
import {
	ENVIRONMENT_VARIABLES,
	REPLACED_VARIABLES,
	SCHEMA_MIGRATION_ENVIRONMENT_VARIABLES,
} from './environmentVariables.js';
import { readConfiguration } from './readConfiguration.js';
import { readSchemaMigrationConfiguration } from './readSchemaMigrationConfiguration.js';
import type { ConfigurationEnvironment, ControllerConfiguration, FieldWithVariable } from './types.js';

type FieldValues = Partial<Record<FieldWithVariable, string | undefined>>;

const freshKey = (): string => randomBytes(32).toString('base64url');

const KEY_ENCRYPTION_KEY = freshKey();

const CURSOR_KEY = freshKey();

// Passwords holding characters a URL escapes, and whitespace kept as given.
const DATABASE_PASSWORD = ` ${randomBytes(12).toString('base64url')}/@:% `;

// A client secret holding characters a form escapes, and whitespace kept as given.
const DIRECTORY_SECRET = ` ${randomBytes(12).toString('base64url')}+&=% `;

// Every variable the Controller requires, and no other.
const REQUIRED: Readonly<Record<string, string>> = {
	backChannelLogoutAudiences: 'portal-test',
	cursorKey: CURSOR_KEY,
	databasePassword: DATABASE_PASSWORD,
	databaseSchema: 'usher',
	databaseUrl: 'postgres://usher_controller@127.0.0.1:5432/usher',
	host: '127.0.0.1',
	identityProviderIssuer: 'https://auth.example.org/realms/usher',
	instanceName: 'usher-1',
	keyEncryptionKey: KEY_ENCRYPTION_KEY,
	managementAudience: 'usher-management',
	managementClients: 'usher-ui',
	port: '8443',
} satisfies FieldValues;

const BASE64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

// 32 bytes leave two bits of the last character unused, which canonical form keeps zero.
const withTrailingBitSet = (key: string): string =>
	`${key.slice(0, -1)}${BASE64URL[BASE64URL.indexOf(key.slice(-1)) | 1] ?? ''}`;

const environmentOf = (values: FieldValues): ConfigurationEnvironment =>
	Object.fromEntries(
		Object.entries(values).map(([field, value]) => [ENVIRONMENT_VARIABLES[field as FieldWithVariable], value]),
	);

const environmentWith = (values: FieldValues): ConfigurationEnvironment => environmentOf({ ...REQUIRED, ...values });

const refusalOf = (environment: ConfigurationEnvironment): StartRefusal => {
	try {
		readConfiguration(environment);
	} catch (refusal) {
		if (refusal instanceof StartRefusal) {
			return refusal;
		}
		throw refusal;
	}
	return assert.fail('the configuration was read, where a refusal was expected');
};

// Everything a refusal shows a reader, as a test searching it for a value would read it.
const shownBy = (refusal: StartRefusal): string =>
	[refusal.message, String(refusal.stack), JSON.stringify(refusal, Object.getOwnPropertyNames(refusal))].join('\n');

const fieldsOf = (configuration: ControllerConfiguration): Omit<ControllerConfiguration, 'clock' | 'logStream'> => {
	const { clock: _clock, logStream: _logStream, ...fields } = configuration;
	return fields;
};

suite('reading the configuration from an environment', () => {
	test('reads every variable into its field', () => {
		const configuration = readConfiguration(
			environmentWith({
				apiDocsClient: 'usher-ui',
				backChannelLogoutAudiences: 'portal-test, submission-test',
				databaseAllowUnverifiedConnection: 'true',
				databaseControlConnections: '3',
				databaseExchangeConnections: '12',
				directoryClientId: 'usher-directory',
				directoryClientSecret: DIRECTORY_SECRET,
				directoryRealm: 'overture',
				directoryUrl: 'https://auth.example.org',
				revision: '6f976d8a0b1c2d3e4f5061728394a5b6c7d8e9f0',
				serviceAccountRole: 'ims-usher-service',
				storeTimeoutMilliseconds: '250',
				trustedProxies: '127.0.0.1,::1',
			}),
		);

		assert.deepEqual(fieldsOf(configuration), {
			apiDocsClient: 'usher-ui',
			backChannelLogoutAudiences: ['portal-test', 'submission-test'],
			cursorKey: CURSOR_KEY,
			databaseAllowUnverifiedConnection: true,
			databaseControlConnections: 3,
			databaseExchangeConnections: 12,
			databasePassword: DATABASE_PASSWORD,
			databaseSchema: 'usher',
			databaseUrl: 'postgres://usher_controller@127.0.0.1:5432/usher',
			directoryClientId: 'usher-directory',
			directoryClientSecret: DIRECTORY_SECRET,
			directoryRealm: 'overture',
			directoryUrl: 'https://auth.example.org',
			host: '127.0.0.1',
			identityProviderIssuer: 'https://auth.example.org/realms/usher',
			instanceName: 'usher-1',
			keyEncryptionKey: KEY_ENCRYPTION_KEY,
			managementAudience: 'usher-management',
			managementClients: ['usher-ui'],
			port: 8443,
			revision: '6f976d8a0b1c2d3e4f5061728394a5b6c7d8e9f0',
			serviceAccountRole: 'ims-usher-service',
			storeTimeoutMilliseconds: 250,
			trustedProxies: ['127.0.0.1', '::1'],
		});
	});

	test('takes the default named for each variable left unset', () => {
		const configuration = readConfiguration(environmentWith({}));

		assert.deepEqual(
			{
				apiDocsClient: configuration.apiDocsClient,
				databaseAllowUnverifiedConnection: configuration.databaseAllowUnverifiedConnection,
				databaseControlConnections: configuration.databaseControlConnections,
				databaseExchangeConnections: configuration.databaseExchangeConnections,
				directoryClientId: configuration.directoryClientId,
				directoryClientSecret: configuration.directoryClientSecret,
				directoryRealm: configuration.directoryRealm,
				directoryUrl: configuration.directoryUrl,
				revision: configuration.revision,
				serviceAccountRole: configuration.serviceAccountRole,
				storeTimeoutMilliseconds: configuration.storeTimeoutMilliseconds,
				trustedProxies: configuration.trustedProxies,
			},
			{
				apiDocsClient: '',
				databaseAllowUnverifiedConnection: false,
				databaseControlConnections: 5,
				databaseExchangeConnections: 10,
				directoryClientId: '',
				directoryClientSecret: '',
				directoryRealm: '',
				directoryUrl: '',
				revision: '',
				serviceAccountRole: 'usher-service-account',
				storeTimeoutMilliseconds: 5000,
				trustedProxies: [],
			},
		);
	});

	test('reads the revision with whitespace around it left out, and none when unset, empty or blank', () => {
		assert.equal(
			readConfiguration(environmentWith({ revision: ' 6f976d8a0b1c2d3e4f5061728394a5b6c7d8e9f0\n' })).revision,
			'6f976d8a0b1c2d3e4f5061728394a5b6c7d8e9f0',
		);
		assert.deepEqual(
			[undefined, '', ' \t'].map((revision) => readConfiguration(environmentWith({ revision })).revision),
			['', '', ''],
		);
	});

	test('gives the system clock and the process standard output, which no variable sets', () => {
		const before = Date.now();

		const configuration = readConfiguration(environmentWith({}));

		assert.ok(configuration.clock.now() >= before);
		assert.ok(configuration.clock.now() <= Date.now());
		assert.equal(configuration.logStream, process.stdout);
	});

	test('refuses each required variable left unset, naming every one in one refusal', () => {
		const refusal = refusalOf({});

		assert.deepEqual(
			refusal.variables,
			Object.keys(REQUIRED).map((field) => ENVIRONMENT_VARIABLES[field as FieldWithVariable]),
		);
	});

	test('refuses each variable the seed file replaces, set empty or not, naming the seed file and never a value', () => {
		Object.keys(REPLACED_VARIABLES).forEach((replaced) =>
			['', 'sekret-value'].forEach((value) => {
				const refusal = refusalOf({
					...environmentWith({}),
					[replaced]: value,
				});

				assert.deepEqual(refusal.variables, [replaced], replaced);
				assert.match(refusal.message, /USHER_SEED_FILE/u);
				assert.equal(refusal.message.includes('sekret-value'), false, replaced);
			}),
		);
	});

	test('refuses a required variable set empty', () => {
		const refusal = refusalOf(environmentWith({ host: '', managementAudience: '' }));

		assert.deepEqual(refusal.variables, [ENVIRONMENT_VARIABLES.host, ENVIRONMENT_VARIABLES.managementAudience]);
		assert.match(refusal.message, /USHER_MANAGEMENT_AUDIENCE is empty/u);
	});

	test('refuses a service-account role set empty, naming its variable', () => {
		const refusal = refusalOf(environmentWith({ serviceAccountRole: '' }));

		assert.deepEqual(refusal.variables, [ENVIRONMENT_VARIABLES.serviceAccountRole]);
		assert.match(refusal.message, /USHER_SERVICE_ACCOUNT_ROLE is empty/u);
	});
});

suite("reading the API documentation page's client", () => {
	test('reads the page as off, its client empty, when the variable is unset or set empty', () => {
		const unset = readConfiguration(environmentWith({}));
		const empty = readConfiguration(environmentWith({ apiDocsClient: '' }));

		assert.deepEqual([unset.apiDocsClient, empty.apiDocsClient], ['', '']);
	});

	test('reads a client listed among the management clients as given', () => {
		const configuration = readConfiguration(
			environmentWith({
				apiDocsClient: 'usher-cli',
				managementClients: 'usher-ui, usher-cli',
			}),
		);

		assert.equal(configuration.apiDocsClient, 'usher-cli');
	});

	test('refuses a client the management clients do not list exactly, naming its variable and the rule', () => {
		const unlisted = ['usher-docs', 'Usher-UI', ' usher-ui', 'usher-ui ', 'usher', 'usher-ui,usher-cli'];

		const refusals = unlisted.map((client) =>
			refusalOf(
				environmentWith({
					apiDocsClient: client,
					managementClients: 'usher-ui,usher-cli',
				}),
			),
		);

		refusals.forEach((refusal, index) => {
			assert.deepEqual(refusal.variables, [ENVIRONMENT_VARIABLES.apiDocsClient], `client ${index}`);
			assert.match(
				refusal.message,
				/USHER_API_DOCS_CLIENT is not one of the clients in USHER_MANAGEMENT_CLIENTS/u,
			);
		});
	});

	test('refuses any client while the management clients are an empty list', () => {
		const refusal = refusalOf(environmentWith({ apiDocsClient: 'usher-ui', managementClients: '' }));

		assert.deepEqual(refusal.variables, [ENVIRONMENT_VARIABLES.apiDocsClient]);
	});

	test('names the management clients alone when their own value is refused, leaving the client unjudged', () => {
		const refusal = refusalOf(
			environmentWith({
				apiDocsClient: 'usher-ui',
				managementClients: 'usher-ui,',
			}),
		);

		assert.deepEqual(refusal.variables, [ENVIRONMENT_VARIABLES.managementClients]);
	});
});

suite('reading the keys', () => {
	test('reads a key with whitespace around it as the key alone', () => {
		const configuration = readConfiguration(
			environmentWith({
				cursorKey: `\t${CURSOR_KEY}\r\n`,
				keyEncryptionKey: ` ${KEY_ENCRYPTION_KEY}\n`,
			}),
		);

		assert.equal(configuration.keyEncryptionKey, KEY_ENCRYPTION_KEY);
		assert.equal(configuration.cursorKey, CURSOR_KEY);
	});

	test('refuses a key in any form but 32 bytes as 43 base64url characters in canonical form, naming its variable and never the key', () => {
		const bytes = Buffer.from(KEY_ENCRYPTION_KEY, 'base64url');
		const forms = [
			bytes.toString('base64'),
			Buffer.alloc(32, 0xfb).toString('base64').replace(/=+$/u, ''),
			bytes.toString('hex'),
			KEY_ENCRYPTION_KEY.slice(0, 42),
			withTrailingBitSet(KEY_ENCRYPTION_KEY),
			`${KEY_ENCRYPTION_KEY.slice(0, 21)} ${KEY_ENCRYPTION_KEY.slice(21)}`,
			`${KEY_ENCRYPTION_KEY}${KEY_ENCRYPTION_KEY.slice(0, 1)}`,
			'',
			'   ',
		];

		const refusals = forms.map((form) => refusalOf(environmentWith({ keyEncryptionKey: form })));

		refusals.forEach((refusal, index) => {
			assert.deepEqual(refusal.variables, [ENVIRONMENT_VARIABLES.keyEncryptionKey]);
			const shown = shownBy(refusal);
			[KEY_ENCRYPTION_KEY, forms[index] ?? '', bytes.toString('hex')]
				.filter((secret) => secret.trim().length > 0)
				.forEach((secret) => assert.equal(shown.includes(secret.trim()), false, `form ${index}`));
		});
	});
});

suite("reading the database's connection", () => {
	test('reads the password as given, whitespace included, from its own variable', () => {
		const configuration = readConfiguration(environmentWith({}));

		assert.equal(configuration.databasePassword, DATABASE_PASSWORD);
	});

	test('refuses a database URL carrying a password, in its user information or as a parameter, naming the variable holding the URL and never the password', () => {
		const marker = randomUUID();
		const cases: readonly FieldValues[] = [
			{ databaseUrl: `postgres://usher_controller:${marker}@127.0.0.1/usher` },
			{
				databaseUrl: `postgres://usher_controller@127.0.0.1/usher?password=${marker}`,
			},
		];

		const refusals = cases.map((values) => refusalOf(environmentWith(values)));

		refusals.forEach((refusal, index) => {
			const [field] = Object.keys(cases[index] ?? {});
			assert.deepEqual(refusal.variables, [ENVIRONMENT_VARIABLES[field as FieldWithVariable]]);
			assert.equal(shownBy(refusal).includes(marker), false);
		});
		assert.match(refusals[0]?.message ?? '', /USHER_DATABASE_PASSWORD/u);
	});

	test("refuses a database URL that is not PostgreSQL's, or no URL at all", () => {
		const refusals = ['mysql://usher@127.0.0.1/usher', 'not a url'].map((databaseUrl) =>
			refusalOf(environmentWith({ databaseUrl })),
		);

		refusals.forEach((refusal) => assert.deepEqual(refusal.variables, [ENVIRONMENT_VARIABLES.databaseUrl]));
	});

	test('reads a postgresql: URL and its parameters as given', () => {
		const databaseUrl = 'postgresql://usher_controller@db.example.org:6432/usher?sslmode=verify-full';

		assert.equal(readConfiguration(environmentWith({ databaseUrl })).databaseUrl, databaseUrl);
	});

	test('reads a database URL naming its role as a user parameter, which the driver also uses', () => {
		const databaseUrl = 'postgres://127.0.0.1:5432/usher?user=usher_controller';

		assert.equal(readConfiguration(environmentWith({ databaseUrl })).databaseUrl, databaseUrl);
	});

	test('refuses a database URL naming no database role, in its user information or as a user parameter, and never quotes the URL', () => {
		const urls = [
			'postgres://127.0.0.1:5432/usher',
			'postgres://@127.0.0.1:5432/usher',
			'postgres://127.0.0.1:5432/usher?user=',
		];

		const refusals = urls.map((databaseUrl) => refusalOf(environmentWith({ databaseUrl })));

		refusals.forEach((refusal) => {
			assert.deepEqual(refusal.variables, [ENVIRONMENT_VARIABLES.databaseUrl]);
			assert.equal(
				refusal.message,
				`the controller refuses to start: ${ENVIRONMENT_VARIABLES.databaseUrl} names no database role; it must name the role the controller connects as`,
			);
			assert.equal(shownBy(refusal).includes('127.0.0.1'), false);
		});
	});
});

suite('verifying the database connection', () => {
	// A CA file of the test's own, standing for a database's CA certificate: its contents are never
	// parsed while the configuration is read.
	const folder = mkdtempSync(join(tmpdir(), 'usher-configuration-'));
	after(() => rmSync(folder, { force: true, recursive: true }));
	const caFile = join(folder, 'root.crt');
	writeFileSync(caFile, '-----BEGIN CERTIFICATE-----\n');
	const missingCaFile = join(folder, 'missing.crt');

	const REMOTE = 'postgres://usher_controller@db.example.org:5432/usher';

	const UNVERIFIED_RULE =
		'connects to a host other than a loopback host or a Unix socket without verifying the server: set sslmode=verify-full, or sslmode=verify-ca with sslrootcert';

	test('takes a connection to a loopback host or a Unix socket as it is, whatever its sslmode', () => {
		const urls = [
			'postgres://usher_controller@127.0.0.1:5432/usher',
			'postgres://usher_controller@localhost:5432/usher?sslmode=disable',
			'postgres://usher_controller@[::1]:5432/usher?sslmode=require',
			'postgres://usher_controller@%2Fvar%2Frun%2Fpostgresql/usher',
			`${REMOTE}?host=/var/run/postgresql`,
			`${REMOTE}?host=localhost`,
		];

		const read = urls.map((databaseUrl) => readConfiguration(environmentWith({ databaseUrl })).databaseUrl);

		assert.deepEqual(read, urls);
	});

	test('takes a connection to any other host verifying the server, by sslmode=verify-full, or sslmode=verify-ca beside a CA file in sslrootcert', () => {
		const urls = [
			`${REMOTE}?sslmode=verify-full`,
			`${REMOTE}?sslmode=verify-full&sslrootcert=${caFile}`,
			`${REMOTE}?sslmode=verify-ca&sslrootcert=${caFile}`,
			`${REMOTE}?sslmode=require&sslmode=verify-full`,
		];

		const read = urls.map((databaseUrl) => readConfiguration(environmentWith({ databaseUrl })).databaseUrl);

		assert.deepEqual(read, urls);
	});

	test('refuses a connection to any other host under every other sslmode, require included, or none, naming the variable and the rule', () => {
		const urls = [
			REMOTE,
			`${REMOTE}?sslmode=disable`,
			`${REMOTE}?sslmode=allow`,
			`${REMOTE}?sslmode=prefer`,
			`${REMOTE}?sslmode=require`,
			`${REMOTE}?sslmode=require&sslrootcert=${caFile}`,
			`${REMOTE}?sslmode=require&uselibpqcompat=true`,
			`${REMOTE}?sslmode=verify-ca`,
			`${REMOTE}?sslmode=no-verify`,
			`${REMOTE}?sslmode=VERIFY-FULL`,
			`${REMOTE}?sslmode=verify-full&sslmode=require`,
			`${REMOTE}?ssl=true`,
		];

		const refusals = urls.map((databaseUrl) => refusalOf(environmentWith({ databaseUrl })));

		refusals.forEach((refusal) => {
			assert.equal(
				refusal.message,
				`the controller refuses to start: ${ENVIRONMENT_VARIABLES.databaseUrl} ${UNVERIFIED_RULE}`,
			);
			assert.equal(shownBy(refusal).includes('db.example.org'), false);
		});
	});

	test('judges the host the driver connects to, refusing a loopback hostname whose host parameter names another host', () => {
		const refusal = refusalOf(
			environmentWith({
				databaseUrl: 'postgres://usher_controller@127.0.0.1:5432/usher?host=db.example.org',
			}),
		);

		assert.deepEqual(refusal.variables, [ENVIRONMENT_VARIABLES.databaseUrl]);
		assert.match(refusal.message, /without verifying the server/u);
	});

	test('refuses a URL naming a CA file in sslrootcert that cannot be read, naming the setting and never the path, wherever it connects and whatever is allowed', () => {
		const environments = [
			{
				databaseUrl: `${REMOTE}?sslmode=verify-full&sslrootcert=${missingCaFile}`,
			},
			{
				databaseUrl: `postgres://usher_controller@127.0.0.1:5432/usher?sslmode=verify-full&sslrootcert=${missingCaFile}`,
			},
			{
				databaseAllowUnverifiedConnection: 'true',
				databaseUrl: `${REMOTE}?sslmode=verify-ca&sslrootcert=${missingCaFile}`,
			},
		];

		const refusals = environments.map((values) => refusalOf(environmentWith(values)));

		refusals.forEach((refusal) => {
			assert.equal(
				refusal.message,
				`the controller refuses to start: ${ENVIRONMENT_VARIABLES.databaseUrl} names a file in sslrootcert that cannot be read`,
			);
			assert.equal(shownBy(refusal).includes(missingCaFile), false);
		});
	});

	test('takes any connection while USHER_DATABASE_ALLOW_UNVERIFIED_CONNECTION is true in any letter case, and refuses that switch written other than true or false', () => {
		const unverifiedUrl = `${REMOTE}?sslmode=require`;
		const allowed = ['true', 'TRUE', 'True', 'tRuE'].map((databaseAllowUnverifiedConnection) =>
			readConfiguration(environmentWith({ databaseAllowUnverifiedConnection, databaseUrl: unverifiedUrl })),
		);
		const verifiedUrl = `${REMOTE}?sslmode=verify-full`;
		const disallowed = ['FALSE', 'False'].map((databaseAllowUnverifiedConnection) =>
			readConfiguration(environmentWith({ databaseAllowUnverifiedConnection, databaseUrl: verifiedUrl })),
		);
		const refusals = [' true', 'true ', 'yes', '1', ''].map((databaseAllowUnverifiedConnection) =>
			refusalOf(
				environmentWith({
					databaseAllowUnverifiedConnection,
					databaseUrl: unverifiedUrl,
				}),
			),
		);

		allowed.forEach((configuration) => {
			assert.equal(configuration.databaseUrl, unverifiedUrl);
			assert.equal(configuration.databaseAllowUnverifiedConnection, true);
		});
		disallowed.forEach((configuration) => {
			assert.equal(configuration.databaseUrl, verifiedUrl);
			assert.equal(configuration.databaseAllowUnverifiedConnection, false);
		});
		assert.equal(
			ENVIRONMENT_VARIABLES.databaseAllowUnverifiedConnection,
			'USHER_DATABASE_ALLOW_UNVERIFIED_CONNECTION',
		);
		refusals.forEach((refusal) => {
			assert.deepEqual(refusal.variables, [
				ENVIRONMENT_VARIABLES.databaseAllowUnverifiedConnection,
				ENVIRONMENT_VARIABLES.databaseUrl,
			]);
		});
	});
});

suite('reading the identity provider', () => {
	test('reads an issuer over https, or over http to a loopback host', () => {
		const issuers = [
			'https://auth.example.org/realms/usher',
			'http://127.0.0.1:8080/realms/usher',
			'http://localhost:8080/realms/usher',
			'http://[::1]:8080/realms/usher',
		];

		const read = issuers.map(
			(identityProviderIssuer) =>
				readConfiguration(environmentWith({ identityProviderIssuer })).identityProviderIssuer,
		);

		assert.deepEqual(read, issuers);
	});

	test('refuses an issuer over http to any other host, or no URL at all', () => {
		const issuers = [
			'http://auth.example.org/realms/usher',
			'http://10.0.0.5/realms/usher',
			'ftp://auth.example.org/realms/usher',
			'auth.example.org/realms/usher',
		];

		issuers.forEach((identityProviderIssuer) =>
			assert.deepEqual(refusalOf(environmentWith({ identityProviderIssuer })).variables, [
				ENVIRONMENT_VARIABLES.identityProviderIssuer,
			]),
		);
	});

	test('refuses an issuer carrying a password, never showing it', () => {
		const marker = randomUUID();
		const refusal = refusalOf(
			environmentWith({
				identityProviderIssuer: `https://usher:${marker}@auth.example.org/realms/usher`,
			}),
		);

		assert.deepEqual(refusal.variables, [ENVIRONMENT_VARIABLES.identityProviderIssuer]);
		assert.equal(shownBy(refusal).includes(marker), false);
	});
});

// A directory's four settings, every one set.
const DIRECTORY: FieldValues = {
	directoryClientId: 'usher-directory',
	directoryClientSecret: DIRECTORY_SECRET,
	directoryRealm: 'overture',
	directoryUrl: 'https://auth.example.org',
};

suite("reading the directory's settings", () => {
	test('reads no directory when none of its four variables is set, unset or empty', () => {
		const read = [undefined, ''].map((value) =>
			readConfiguration(
				environmentWith({
					directoryClientId: value,
					directoryClientSecret: value,
					directoryRealm: value,
					directoryUrl: value,
				}),
			),
		);

		assert.deepEqual(
			read.map(({ directoryUrl }) => directoryUrl),
			['', ''],
		);
	});

	test('refuses some of its four variables set, naming each left unset or empty and never a value', () => {
		const marker = randomUUID();
		const refusal = refusalOf(
			environmentWith({
				directoryClientId: 'usher-directory',
				directoryClientSecret: undefined,
				directoryRealm: marker,
				directoryUrl: '',
			}),
		);

		assert.deepEqual(refusal.variables, [
			ENVIRONMENT_VARIABLES.directoryClientSecret,
			ENVIRONMENT_VARIABLES.directoryUrl,
		]);
		assert.equal(shownBy(refusal).includes(marker), false);
	});

	test('reads a directory over https, or over http to a loopback host, with its realm, client and secret as given', () => {
		const urls = [
			'https://auth.example.org',
			'https://auth.example.org/auth',
			'http://127.0.0.1:8080',
			'http://localhost:8080',
			'http://[::1]:8080',
		];

		const read = urls.map((directoryUrl) => readConfiguration(environmentWith({ ...DIRECTORY, directoryUrl })));

		assert.deepEqual(
			read.map(({ directoryUrl }) => directoryUrl),
			urls,
		);
		read.forEach(({ directoryClientId, directoryClientSecret, directoryRealm }) => {
			assert.deepEqual(
				{ directoryClientId, directoryClientSecret, directoryRealm },
				{
					directoryClientId: 'usher-directory',
					directoryClientSecret: DIRECTORY_SECRET,
					directoryRealm: 'overture',
				},
			);
		});
	});

	test('refuses a directory over http to any other host, or no URL at all, naming its variable', () => {
		const urls = ['http://auth.example.org', 'http://10.0.0.5:8080', 'ftp://auth.example.org', 'auth.example.org'];

		urls.forEach((directoryUrl) =>
			assert.deepEqual(refusalOf(environmentWith({ ...DIRECTORY, directoryUrl })).variables, [
				ENVIRONMENT_VARIABLES.directoryUrl,
			]),
		);
	});

	test('refuses a directory naming no realm, client or secret, naming each variable left unset or empty', () => {
		const refusal = refusalOf(
			environmentWith({
				directoryClientId: '',
				directoryClientSecret: undefined,
				directoryRealm: '',
				directoryUrl: 'https://auth.example.org',
			}),
		);

		assert.deepEqual(refusal.variables, [
			ENVIRONMENT_VARIABLES.directoryClientId,
			ENVIRONMENT_VARIABLES.directoryClientSecret,
			ENVIRONMENT_VARIABLES.directoryRealm,
		]);
	});

	test('never shows the client secret or a password in the URL in a refusal', () => {
		const marker = randomUUID();
		const refusal = refusalOf(
			environmentWith({
				...DIRECTORY,
				directoryClientSecret: marker,
				directoryUrl: `https://usher:${marker}@auth.example.org`,
				port: 'refused',
			}),
		);

		assert.deepEqual(refusal.variables, [ENVIRONMENT_VARIABLES.directoryUrl, ENVIRONMENT_VARIABLES.port]);
		assert.equal(shownBy(refusal).includes(marker), false);
	});
});

suite('reading numbers and lists', () => {
	test('refuses anything but a whole number written in digits', () => {
		const values = ['1.5', '-1', '1e3', ' 5', '0x10', '', 'ten'];

		values.forEach((value) =>
			assert.deepEqual(
				refusalOf(environmentWith({ storeTimeoutMilliseconds: value })).variables,
				[ENVIRONMENT_VARIABLES.storeTimeoutMilliseconds],
				value,
			),
		);
	});

	test('refuses a number outside its bounds, naming them', () => {
		const cases = [
			{ said: /from 0 to 65535/u, values: { port: '65536' } },
			{ said: /at least 1/u, values: { databaseControlConnections: '0' } },
			{ said: /at least 1/u, values: { databaseExchangeConnections: '0' } },
			{
				said: /from 1 to 2147483647/u,
				values: { storeTimeoutMilliseconds: '2147483648' },
			},
			{
				said: /at least 1/u,
				values: { databaseControlConnections: '9007199254740993' },
			},
		];

		cases.forEach(({ said, values }) => assert.match(refusalOf(environmentWith(values)).message, said));
	});

	test('reads port 0, asking for any free port, and the longest timer a millisecond setting may hold', () => {
		const configuration = readConfiguration(environmentWith({ port: '0', storeTimeoutMilliseconds: '2147483647' }));

		assert.equal(configuration.port, 0);
		assert.equal(configuration.storeTimeoutMilliseconds, 2_147_483_647);
	});

	test('reads a list empty for an empty value, and refuses an empty entry between its commas', () => {
		assert.deepEqual(readConfiguration(environmentWith({ managementClients: '' })).managementClients, []);
		assert.deepEqual(refusalOf(environmentWith({ managementClients: 'usher-ui,' })).variables, [
			ENVIRONMENT_VARIABLES.managementClients,
		]);
	});

	test('reads trusted proxies as IP addresses and CIDR ranges of either version', () => {
		const configuration = readConfiguration(
			environmentWith({
				trustedProxies: '10.42.0.0/16, 192.0.2.7, fd00::/8, ::1, 192.0.2.7/32, ::ffff:10.0.0.0/104',
			}),
		);

		assert.deepEqual(configuration.trustedProxies, [
			'10.42.0.0/16',
			'192.0.2.7',
			'fd00::/8',
			'::1',
			'192.0.2.7/32',
			'::ffff:10.0.0.0/104',
		]);
	});

	test('refuses a trusted proxy that is neither an IP address nor a CIDR range, and a range of every address of an IP version', () => {
		const refused = [
			'127.0.0.1,proxy.local',
			'10.0.0.0/33',
			'fd00::/129',
			'10.0.0.0/',
			'10.0.0.0/08',
			'10.0.0.0/+8',
			'10.0.0.0/8/8',
			'proxy.local/8',
			'0.0.0.0/0',
			'::/0',
			'::ffff:0:0/96',
			'::ffff:0.0.0.0/96',
			'::ffff:10.0.0.0/96',
			'::/80',
		].map((trustedProxies) => ({
			trustedProxies,
			variables: refusalOf(environmentWith({ trustedProxies })).variables,
		}));

		refused.forEach(({ trustedProxies, variables }) =>
			assert.deepEqual(variables, [ENVIRONMENT_VARIABLES.trustedProxies], trustedProxies),
		);
	});
});

suite('a refusal of the configuration', () => {
	test('names each variable at fault and never the value it refused', () => {
		const marker = `refused-${randomUUID()}`;
		const fields: readonly FieldWithVariable[] = [
			'cursorKey',
			'databaseControlConnections',
			'databaseExchangeConnections',
			'databaseUrl',
			'identityProviderIssuer',
			'keyEncryptionKey',
			'port',
			'storeTimeoutMilliseconds',
			'trustedProxies',
		];

		const refusal = refusalOf(environmentWith(Object.fromEntries(fields.map((field) => [field, marker]))));

		assert.deepEqual(
			refusal.variables,
			fields.map((field) => ENVIRONMENT_VARIABLES[field]),
		);
		assert.equal(shownBy(refusal).includes(marker), false);
	});
});

// The rule a refusal gives for one variable, as its message words it after the variable's name.
const ruleFor = (refusal: StartRefusal, variable: string): string | undefined =>
	refusal.message
		.slice(refusal.message.indexOf(': ') + 2)
		.split('; ')
		.find((problem) => problem.startsWith(`${variable} `))
		?.slice(variable.length + 1);

// Every variable the schema migration command requires, and no other.
const SCHEMA_MIGRATION_REQUIRED: ConfigurationEnvironment = {
	[ENVIRONMENT_VARIABLES.databaseSchema]: 'usher',
	[SCHEMA_MIGRATION_ENVIRONMENT_VARIABLES.databasePassword]: DATABASE_PASSWORD,
	[SCHEMA_MIGRATION_ENVIRONMENT_VARIABLES.databaseUrl]: 'postgres://usher_migration@127.0.0.1:5432/usher',
	[ENVIRONMENT_VARIABLES.databaseUrl]: REQUIRED.databaseUrl,
};

const schemaMigrationRefusalOf = (environment: ConfigurationEnvironment): StartRefusal => {
	try {
		readSchemaMigrationConfiguration(environment);
	} catch (refusal) {
		if (refusal instanceof StartRefusal) {
			return refusal;
		}
		throw refusal;
	}
	return assert.fail('the configuration was read, where a refusal was expected');
};

// A refusal's problems, without what opens its message.
const problemsOf = ({ message }: StartRefusal): string => message.slice(message.indexOf(': ') + 2);

suite("the controller's database URL", () => {
	test('is refused by the schema migration command as the controller refuses it, when it names no database role or carries a password', () => {
		const databaseUrls = [
			'postgres://127.0.0.1:5432/usher',
			`postgres://usher_controller:${randomUUID()}@127.0.0.1:5432/usher`,
		];

		const refusals = databaseUrls.map((databaseUrl) => ({
			controller: refusalOf(environmentWith({ databaseUrl })),
			migration: schemaMigrationRefusalOf({
				...SCHEMA_MIGRATION_REQUIRED,
				[ENVIRONMENT_VARIABLES.databaseUrl]: databaseUrl,
			}),
		}));

		refusals.forEach(({ controller, migration }) => {
			assert.deepEqual(migration.variables, [ENVIRONMENT_VARIABLES.databaseUrl]);
			assert.deepEqual(migration.variables, controller.variables);
			assert.equal(problemsOf(migration), problemsOf(controller));
		});
	});
});

suite("the controller's configuration", () => {
	test("reads none of the schema migration command's own variables, so a controller never holds the schema migration role's password", () => {
		const asked = new Set<string>();
		const environment = new Proxy(
			{
				...environmentWith({}),
				...Object.fromEntries(
					Object.values(SCHEMA_MIGRATION_ENVIRONMENT_VARIABLES).map((variable) => [variable, 'set']),
				),
			},
			{
				get: (target, name, receiver): unknown => {
					asked.add(String(name));
					return Reflect.get(target, name, receiver);
				},
			},
		);

		readConfiguration(environment);

		assert.equal(asked.has(ENVIRONMENT_VARIABLES.databaseUrl), true);
		assert.deepEqual(
			Object.values(SCHEMA_MIGRATION_ENVIRONMENT_VARIABLES).filter((variable) => asked.has(variable)),
			[],
		);
	});
});
