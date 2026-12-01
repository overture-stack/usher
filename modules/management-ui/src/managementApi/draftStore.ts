import { DRAFT_LIFETIME_MINUTES } from './hostInterface.js';

const KEY_PREFIX = 'usher-management-ui:draft:';

const LIFETIME_MS = DRAFT_LIFETIME_MINUTES * 60_000;

/** A form's typed fields, by name, as a draft keeps them. */
export type DraftFields = Readonly<Record<string, string>>;

/** A draft given back to the screen that saved it. */
export interface TakenDraft {
	fields: DraftFields;

	/** The operation the screen was sending, such as `addHolder`. */
	operation: string;
}

/** Where a draft store keeps drafts, whose they are, and what time it is. */
export interface DraftStoreSettings {
	/** The current time, in milliseconds since the epoch. */
	now: () => number;

	/** The signed-in person's opaque key, the host's `draftOwner`; `undefined` while there is none. */
	owner: () => string | undefined;

	/** The storage to keep drafts in, `sessionStorage` in a browser; `undefined` where there is none. */
	storage: () => Storage | undefined;
}

/** Saves a screen's step-up draft, and gives it back once, to the same person, within its lifetime. */
export interface DraftStore {
	/** Removes the screen's draft, as cancelling does. */
	clear(screen: string): void;

	/**
	 * Replaces the screen's draft with these fields, saving nothing while the host names no owner.
	 *
	 * @param screen the screen and what it shows, such as `holders:STUDY-A1`.
	 * @param operation the operation being sent.
	 * @param fields the form's typed fields alone.
	 */
	save(screen: string, operation: string, fields: DraftFields): void;

	/**
	 * Removes the screen's draft and gives it back, unless its owner differs from the person signed in
	 * now, it is older than its lifetime or dated after now, or it cannot be read.
	 */
	take(screen: string): TakenDraft | undefined;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const isFields = (value: unknown): value is DraftFields =>
	isRecord(value) && Object.values(value).every((field) => typeof field === 'string');

// Runs a use of storage, returning the fallback where storage is absent or throws.
const withStorage = <Answer>(
	settings: DraftStoreSettings,
	use: (storage: Storage) => Answer,
	fallback: Answer,
): Answer => {
	try {
		const storage = settings.storage();
		return storage === undefined ? fallback : use(storage);
	} catch {
		return fallback;
	}
};

// The saved draft for its owner within its lifetime, or undefined.
const readDraft = (text: string | null, owner: string | undefined, now: number): TakenDraft | undefined => {
	const parsed: unknown = (() => {
		try {
			return text === null ? undefined : JSON.parse(text);
		} catch {
			return undefined;
		}
	})();
	if (
		isRecord(parsed) &&
		isFields(parsed['fields']) &&
		typeof parsed['operation'] === 'string' &&
		typeof parsed['savedAt'] === 'number' &&
		owner !== undefined &&
		parsed['owner'] === owner &&
		parsed['savedAt'] <= now &&
		now - parsed['savedAt'] <= LIFETIME_MS
	) {
		return { fields: parsed['fields'], operation: parsed['operation'] };
	}
	return undefined;
};

/**
 * A draft store over the given storage. Every use of storage is guarded, so a store without storage,
 * or with storage that throws, saves nothing and gives nothing back.
 *
 * @param settings the storage, the owner and the clock.
 */
export const createDraftStore = (settings: DraftStoreSettings): DraftStore => {
	const keyOf = (screen: string): string => `${KEY_PREFIX}${screen}`;
	const clear = (screen: string): void => {
		withStorage(settings, (storage) => storage.removeItem(keyOf(screen)), undefined);
	};
	return {
		clear,
		save: (screen, operation, fields) => {
			const owner = settings.owner();
			clear(screen);
			if (owner !== undefined) {
				const draft = { fields, operation, owner, savedAt: settings.now() };
				withStorage(settings, (storage) => storage.setItem(keyOf(screen), JSON.stringify(draft)), undefined);
			}
		},
		take: (screen) => {
			const text = withStorage(settings, (storage) => storage.getItem(keyOf(screen)), null);
			clear(screen);
			return readDraft(text, settings.owner(), settings.now());
		},
	};
};
