import { describe, expect, it } from 'vitest';

import { createDraftStore, type DraftStoreSettings } from './draftStore.js';
import { DRAFT_LIFETIME_MINUTES } from './hostInterface.js';

const LIFETIME_MS = DRAFT_LIFETIME_MINUTES * 60_000;

// A Storage holding its entries in a Map, as sessionStorage would.
const memoryStorage = (): Storage => {
	const entries = new Map<string, string>();
	return {
		clear: () => entries.clear(),
		getItem: (key) => entries.get(key) ?? null,
		key: (index) => [...entries.keys()][index] ?? null,
		get length() {
			return entries.size;
		},
		removeItem: (key) => {
			entries.delete(key);
		},
		setItem: (key, value) => {
			entries.set(key, value);
		},
	};
};

// Settings whose owner and clock a test can change between a save and a take.
const settingsFor = (
	storage: Storage | undefined,
): DraftStoreSettings & { clock: { now: number }; person: { owner: string | undefined } } => {
	const clock = { now: 1_000_000 };
	const person: { owner: string | undefined } = { owner: 'owner-a' };
	return { clock, now: () => clock.now, owner: () => person.owner, person, storage: () => storage };
};

const FIELDS = { email: 'ana@example.org', role: 'submitter' };

describe('the step-up draft store', () => {
	it('gives back what was saved for a screen, to the person who saved it', () => {
		const settings = settingsFor(memoryStorage());
		const store = createDraftStore(settings);

		store.save('holders:STUDY-A1', 'addHolder', FIELDS);

		expect(store.take('holders:STUDY-A1')).toEqual({ fields: FIELDS, operation: 'addHolder' });
	});

	it('clears a draft as it gives it back, so a second take finds none', () => {
		const store = createDraftStore(settingsFor(memoryStorage()));

		store.save('holders:STUDY-A1', 'addHolder', FIELDS);
		store.take('holders:STUDY-A1');

		expect(store.take('holders:STUDY-A1')).toBeUndefined();
	});

	it('gives nothing back, and clears the draft, when the person signed in has changed', () => {
		const settings = settingsFor(memoryStorage());
		const store = createDraftStore(settings);

		store.save('holders:STUDY-A1', 'addHolder', FIELDS);
		settings.person.owner = 'owner-b';
		const taken = store.take('holders:STUDY-A1');
		settings.person.owner = 'owner-a';

		expect(taken).toBeUndefined();
		expect(store.take('holders:STUDY-A1')).toBeUndefined();
	});

	it('gives nothing back while nobody is signed in', () => {
		const settings = settingsFor(memoryStorage());
		const store = createDraftStore(settings);

		store.save('holders:STUDY-A1', 'addHolder', FIELDS);
		settings.person.owner = undefined;

		expect(store.take('holders:STUDY-A1')).toBeUndefined();
	});

	it('saves nothing while the host names no owner', () => {
		const storage = memoryStorage();
		const settings = settingsFor(storage);
		settings.person.owner = undefined;

		createDraftStore(settings).save('holders:STUDY-A1', 'addHolder', FIELDS);

		expect(storage.length).toBe(0);
	});

	it('keeps a draft through its whole lifetime and discards it the moment after', () => {
		const settings = settingsFor(memoryStorage());
		const store = createDraftStore(settings);

		store.save('holders:STUDY-A1', 'addHolder', FIELDS);
		settings.clock.now += LIFETIME_MS;
		const atTheEnd = store.take('holders:STUDY-A1');
		store.save('holders:STUDY-A1', 'addHolder', FIELDS);
		settings.clock.now += LIFETIME_MS + 1;
		const justAfter = store.take('holders:STUDY-A1');

		expect(atTheEnd).toEqual({ fields: FIELDS, operation: 'addHolder' });
		expect(justAfter).toBeUndefined();
	});

	it('discards a draft dated after now, which no save made', () => {
		const settings = settingsFor(memoryStorage());
		const store = createDraftStore(settings);

		store.save('holders:STUDY-A1', 'addHolder', FIELDS);
		settings.clock.now -= 1;

		expect(store.take('holders:STUDY-A1')).toBeUndefined();
	});

	it('replaces an earlier draft for the same screen, leaving other screens alone', () => {
		const store = createDraftStore(settingsFor(memoryStorage()));

		store.save('holders:STUDY-A1', 'addHolder', FIELDS);
		store.save('holders:STUDY-B2', 'addHolder', { email: 'bo@example.org', role: 'submitter' });
		store.save('holders:STUDY-A1', 'removeHolder', { reason: 'grantedInError' });

		expect(store.take('holders:STUDY-A1')).toEqual({
			fields: { reason: 'grantedInError' },
			operation: 'removeHolder',
		});
		expect(store.take('holders:STUDY-B2')).toEqual({
			fields: { email: 'bo@example.org', role: 'submitter' },
			operation: 'addHolder',
		});
	});

	it('clears a draft on request, as cancelling does', () => {
		const store = createDraftStore(settingsFor(memoryStorage()));

		store.save('holders:STUDY-A1', 'addHolder', FIELDS);
		store.clear('holders:STUDY-A1');

		expect(store.take('holders:STUDY-A1')).toBeUndefined();
	});

	it('gives nothing back from an entry it cannot read, and clears it', () => {
		const storage = memoryStorage();
		const store = createDraftStore(settingsFor(storage));
		store.save('holders:STUDY-A1', 'addHolder', FIELDS);
		const key = storage.key(0) ?? '';

		storage.setItem(key, '{not json');
		const fromBadJson = store.take('holders:STUDY-A1');
		storage.setItem(key, JSON.stringify({ fields: FIELDS, owner: 'owner-a' }));
		const fromMissingMembers = store.take('holders:STUDY-A1');

		expect(fromBadJson).toBeUndefined();
		expect(fromMissingMembers).toBeUndefined();
		expect(storage.length).toBe(0);
	});

	it('stores only the operation, the fields it was given, the owner key and the time', () => {
		const storage = memoryStorage();
		createDraftStore(settingsFor(storage)).save('holders:STUDY-A1', 'addHolder', FIELDS);

		expect(JSON.parse(storage.getItem(storage.key(0) ?? '') ?? '{}')).toEqual({
			fields: FIELDS,
			operation: 'addHolder',
			owner: 'owner-a',
			savedAt: 1_000_000,
		});
	});

	it('works without storage, saving nothing and giving nothing back', () => {
		const store = createDraftStore(settingsFor(undefined));

		store.save('holders:STUDY-A1', 'addHolder', FIELDS);

		expect(store.take('holders:STUDY-A1')).toBeUndefined();
	});

	it('works when storage throws on every use, as a browser refusing it can', () => {
		const throwing = (): never => {
			throw new Error('denied');
		};
		const store = createDraftStore({
			now: () => 1,
			owner: () => 'owner-a',
			storage: () => ({
				clear: throwing,
				getItem: throwing,
				key: throwing,
				length: 0,
				removeItem: throwing,
				setItem: throwing,
			}),
		});

		expect(() => store.save('holders:STUDY-A1', 'addHolder', FIELDS)).not.toThrow();
		expect(store.take('holders:STUDY-A1')).toBeUndefined();
		expect(() => store.clear('holders:STUDY-A1')).not.toThrow();
	});
});
