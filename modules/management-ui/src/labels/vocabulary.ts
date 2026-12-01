/** A noun as the package's text uses it: alone, in the plural, and after an indefinite article. */
export interface Noun {
	/** With its indefinite article, such as `an owner`: articles differ between words, so each noun names its own. */
	indefinite: string;

	plural: string;
	singular: string;
}

/**
 * The words an instance uses for Usher's concepts, which every message and label is built from, so no
 * deployment's vocabulary is fixed in the package's text. An instance calling resources studies sets
 * `resource` to `{ indefinite: 'a study', plural: 'studies', singular: 'study' }`. Each word is used
 * mid-sentence, in lower case.
 */
export interface Vocabulary {
	category: Noun;

	/** A grant as a noun; the package's text says "give access" for the act, never "grant" as a verb. */
	grant: Noun;

	/** Whoever a grant is given to; "person" by default, since Usher keeps bare "holder" out of text. */
	holder: Noun;

	owner: Noun;
	platformAdministrator: Noun;
	resource: Noun;
	role: Noun;
}

/** Usher's own words, which an instance replaces as it needs. */
export const DEFAULT_VOCABULARY: Vocabulary = Object.freeze({
	category: Object.freeze({ indefinite: 'a category', plural: 'categories', singular: 'category' }),
	grant: Object.freeze({ indefinite: 'a grant', plural: 'grants', singular: 'grant' }),
	holder: Object.freeze({ indefinite: 'a person', plural: 'people', singular: 'person' }),
	owner: Object.freeze({ indefinite: 'an owner', plural: 'owners', singular: 'owner' }),
	platformAdministrator: Object.freeze({
		indefinite: 'a platform administrator',
		plural: 'platform administrators',
		singular: 'platform administrator',
	}),
	resource: Object.freeze({ indefinite: 'a resource', plural: 'resources', singular: 'resource' }),
	role: Object.freeze({ indefinite: 'a role', plural: 'roles', singular: 'role' }),
});

/** A message: fixed text, or text built from the instance's vocabulary. */
export type Message = string | ((vocabulary: Vocabulary) => string);

/**
 * A message's text in an instance's vocabulary.
 *
 * @param message the message.
 * @param vocabulary the instance's words.
 */
export const messageText = (message: Message, vocabulary: Vocabulary): string =>
	typeof message === 'string' ? message : message(vocabulary);

/**
 * A word with its first letter in upper case, for a vocabulary word starting a label or a title.
 *
 * @param text the word or phrase.
 */
export const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
