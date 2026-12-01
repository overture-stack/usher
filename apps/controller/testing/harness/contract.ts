import { readFile } from 'node:fs/promises';

const SCHEMA_PREFIX = '#/components/schemas/';

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const memberOf = (value: unknown, name: string): unknown => (isRecord(value) ? value[name] : undefined);

/** The Controller's committed contract, `openapi.json`, as parsed and otherwise unread. */
export const committedContract = async (): Promise<unknown> =>
	JSON.parse(await readFile(new URL('../../openapi.json', import.meta.url), 'utf8'));

/**
 * The names of the schemas any operation of a contract takes as its JSON request body, sorted.
 *
 * @param contract the contract, as {@link committedContract} reads it.
 */
export const requestSchemaNames = (contract: unknown): readonly string[] => {
	const paths = memberOf(contract, 'paths');
	return [
		...new Set(
			(isRecord(paths) ? Object.values(paths) : [])
				.flatMap((item) => (isRecord(item) ? Object.values(item) : []))
				.map((operation) =>
					memberOf(
						memberOf(
							memberOf(memberOf(memberOf(operation, 'requestBody'), 'content'), 'application/json'),
							'schema',
						),
						'$ref',
					),
				)
				.filter((reference): reference is string => typeof reference === 'string')
				.filter((reference) => reference.startsWith(SCHEMA_PREFIX))
				.map((reference) => reference.slice(SCHEMA_PREFIX.length)),
		),
	].toSorted();
};

/**
 * A schema's `reason` property as a contract states it, `undefined` for a schema holding none.
 *
 * @param contract the contract, as {@link committedContract} reads it.
 * @param schemaName the schema's name under `components.schemas`.
 */
export const reasonOf = (contract: unknown, schemaName: string): unknown =>
	memberOf(
		memberOf(memberOf(memberOf(memberOf(contract, 'components'), 'schemas'), schemaName), 'properties'),
		'reason',
	);

/**
 * The values a schema's `reason` enum lists, in the contract's order; none for a reason with no enum.
 *
 * @param contract the contract, as {@link committedContract} reads it.
 * @param schemaName the schema's name under `components.schemas`.
 */
export const reasonEnumOf = (contract: unknown, schemaName: string): readonly unknown[] => {
	const listed = memberOf(reasonOf(contract, schemaName), 'enum');
	return Array.isArray(listed) ? listed : [];
};
