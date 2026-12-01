// Keys a value of the type must carry.
type RequiredKeys<Shape> = {
	[Key in keyof Shape]-?: object extends Pick<Shape, Key> ? never : Key;
}[keyof Shape];

// Keys a value of the type may leave out.
type OptionalKeys<Shape> = Exclude<keyof Shape, RequiredKeys<Shape>>;

/**
 * A type's field names at runtime, split by whether a value must carry them, so a test can hold the
 * type to the schema it mirrors.
 */
export interface FieldManifest<Shape> {
	optional: readonly OptionalKeys<Shape>[];
	required: readonly RequiredKeys<Shape>[];
}

// `unknown` when the listed names cover every name of the kind; otherwise an object whose
// `missingFromManifest` names the gap in the compiler's message.
type Covers<Listed, All> = [Exclude<All, Listed>] extends [never]
	? unknown
	: { missingFromManifest: Exclude<All, Listed> };

/**
 * A type's field manifest, checked by the compiler to list every required and every optional field of
 * the type and nothing else.
 *
 * @returns a function taking the manifest, which fails to compile while the manifest misses a field.
 */
export const fieldsOf =
	<Shape>() =>
	<Manifest extends FieldManifest<Shape>>(
		manifest: Manifest &
			Covers<Manifest['required'][number], RequiredKeys<Shape>> &
			Covers<Manifest['optional'][number], OptionalKeys<Shape>>,
	): FieldManifest<Shape> =>
		manifest;
