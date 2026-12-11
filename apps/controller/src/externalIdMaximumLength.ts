/**
 * The platform's maximum length of an externalId, in characters, a character outside the Basic Multilingual Plane
 * counting once. An instance may cap it lower with its `externalIdMaximumLength` setting, never above. Held in this
 * file, which imports nothing, so the resources and the settings both read it without a cycle.
 */
export const EXTERNAL_ID_MAXIMUM_LENGTH = 128;
