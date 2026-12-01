const PARAMETER = /\{([^}]+)\}/g;

/**
 * A contract path with each `{parameter}` filled in by its value, percent-encoded as one path segment,
 * so a value holding `/`, `?`, `#`, `+` or `@` can never change which operation the path names.
 *
 * @param template the path as the contract names it, such as `/admin/resources/{externalId}/grants`.
 * @param values each parameter's value, by name.
 * @throws when the template names a parameter with no value given.
 */
export const managementPath = (template: string, values: Readonly<Record<string, string>>): string =>
	template.replaceAll(PARAMETER, (_match: string, parameterName: string) => {
		const value = values[parameterName];
		if (value !== undefined) {
			return encodeURIComponent(value);
		}
		throw new Error(`no value for the path parameter ${parameterName}`);
	});
