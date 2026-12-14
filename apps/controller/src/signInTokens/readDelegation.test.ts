import assert from 'node:assert/strict';
import { suite, test } from 'node:test';

import { REFUSED_SUBJECT_MAXIMUM_LENGTH } from '../eventLog/index.js';
import { DELEGATION_CHAIN_MAXIMUM_LENGTH, delegationOf } from './readDelegation.js';

// An `act` claim `levels` deep, whose level n names `party-n`, so the outermost is `party-1`.
const chainOfLevels = (levels: number, level = 1): Readonly<Record<string, unknown>> => ({
	...(level < levels ? { act: chainOfLevels(levels, level + 1) } : {}),
	sub: `party-${String(level)}`,
});

suite("reading a sign-in token's client from its azp", () => {
	test('gives the azp as the client where it is a non-empty string', () => {
		// Given a token naming its client in azp.
		const claims = { azp: 'portal-test' };

		// When its delegation is read.
		const delegation = delegationOf(claims);

		// Then the client is the azp.
		assert.deepEqual(delegation, { clientId: 'portal-test' });
	});

	test('gives no client where the token carries no azp', () => {
		// Given a token with no azp.
		// When its delegation is read.
		const delegation = delegationOf({ sub: 'ana' });

		// Then the client member is absent.
		assert.equal(Object.hasOwn(delegation, 'clientId'), false);
	});

	test('gives no client where the azp is not a string', () => {
		// Given tokens whose azp is a number, a list, an object, a boolean and null.
		const readings = [7, ['portal-test'], { id: 'portal-test' }, true, null].map((azp) => delegationOf({ azp }));

		// When their delegations are read.
		// Then none names a client.
		assert.deepEqual(
			readings,
			readings.map(() => ({})),
		);
	});

	test('gives no client where the azp holds a NUL or a lone surrogate, text the store cannot hold', () => {
		// Given tokens whose azp holds a NUL, and a lone surrogate.
		// When their delegations are read.
		const readings = ['portal\u0000test', 'portal\ud800test'].map((azp) => delegationOf({ azp }));

		// Then neither names a client, the value left out whole.
		assert.deepEqual(
			readings,
			readings.map(() => ({})),
		);
	});

	test('gives no client where the azp is empty', () => {
		// Given a token whose azp is the empty string.
		// When its delegation is read.
		const delegation = delegationOf({ azp: '' });

		// Then the client member is absent.
		assert.deepEqual(delegation, {});
	});

	test('keeps a 255-character azp and drops a 256-character one', () => {
		// Given tokens whose azp is at the bound and one character past it.
		const atTheBound = 'c'.repeat(REFUSED_SUBJECT_MAXIMUM_LENGTH);
		const pastTheBound = 'd'.repeat(REFUSED_SUBJECT_MAXIMUM_LENGTH + 1);

		// When their delegations are read.
		const [named, unnamed] = [atTheBound, pastTheBound].map((azp) => delegationOf({ azp }));

		// Then the one at the bound names its client whole, and the one past it names none.
		assert.equal(REFUSED_SUBJECT_MAXIMUM_LENGTH, 255);
		assert.deepEqual(named, { clientId: atTheBound });
		assert.deepEqual(unnamed, {});
	});
});

suite("reading a sign-in token's delegation chain from its act claim", () => {
	test('gives no chain where the token carries no act', () => {
		// Given a token with no act.
		// When its delegation is read.
		const delegation = delegationOf({ azp: 'portal-test' });

		// Then the chain member is absent.
		assert.equal(Object.hasOwn(delegation, 'delegationChain'), false);
	});

	test('gives the one party of an act with one level', () => {
		// Given a token whose act names one party.
		const claims = { act: { sub: 'mcp-server' } };

		// When its delegation is read.
		const delegation = delegationOf(claims);

		// Then the chain holds that party.
		assert.deepEqual(delegation, { delegationChain: ['mcp-server'] });
	});

	test('gives the parties of an act with three levels, outermost first', () => {
		// Given a token whose act nests two further parties.
		const claims = { act: { act: { act: { sub: 'third' }, sub: 'second' }, sub: 'first' } };

		// When its delegation is read.
		const delegation = delegationOf(claims);

		// Then the chain lists them from the outermost, the party acting now, inward.
		assert.deepEqual(delegation.delegationChain, ['first', 'second', 'third']);
	});

	test('gives no chain where any level names no sub', () => {
		// Given tokens whose act has no sub at its first level, and at its second.
		const readings = [{ act: { act: { sub: 'inner' } } }, { act: { act: {}, sub: 'outer' } }].map((claims) =>
			delegationOf(claims),
		);

		// When their delegations are read.
		// Then neither records a chain, the outer party included.
		assert.deepEqual(
			readings,
			readings.map(() => ({})),
		);
	});

	test('gives no chain where a sub is not a string', () => {
		// Given tokens whose act names a party by a number, a list, an object and null.
		const readings = [7, ['mcp-server'], { id: 'mcp-server' }, null].map((sub) => delegationOf({ act: { sub } }));

		// When their delegations are read.
		// Then none records a chain.
		assert.deepEqual(
			readings,
			readings.map(() => ({})),
		);
	});

	test('gives no chain where a party holds a NUL or a lone surrogate in its sub, at any level', () => {
		// Given tokens whose outer party's sub holds a NUL, and whose nested party's sub holds a lone surrogate.
		const outerNul = { act: { act: { sub: 'inner' }, sub: 'outer\u0000' } };
		const nestedSurrogate = { act: { act: { sub: 'inner\udc00' }, sub: 'outer' } };

		// When their delegations are read.
		const readings = [outerNul, nestedSurrogate].map((claims) => delegationOf(claims));

		// Then neither records a chain, the well-formed party included.
		assert.deepEqual(
			readings,
			readings.map(() => ({})),
		);
	});

	test('gives no chain where a sub is empty', () => {
		// Given a token whose act names a party by the empty string.
		// When its delegation is read.
		const delegation = delegationOf({ act: { sub: '' } });

		// Then no chain is recorded.
		assert.deepEqual(delegation, {});
	});

	test('keeps a 255-character sub at the second level and drops the chain for a 256-character one', () => {
		// Given tokens whose second party has a sub of 255 characters, and another of 256 characters.
		const atTheBound = 's'.repeat(REFUSED_SUBJECT_MAXIMUM_LENGTH);
		const pastTheBound = 't'.repeat(REFUSED_SUBJECT_MAXIMUM_LENGTH + 1);

		// When their delegations are read.
		const [kept, left] = [atTheBound, pastTheBound].map((sub) =>
			delegationOf({ act: { act: { sub }, sub: 'first' } }),
		);

		// Then the first records both parties whole, and the second records no chain, the first party included.
		assert.deepEqual(kept, { delegationChain: ['first', atTheBound] });
		assert.deepEqual(left, {});
	});

	test('keeps a 10-level chain and drops an 11-level one', () => {
		// Given tokens whose act has the most levels recorded, and one more.
		assert.equal(DELEGATION_CHAIN_MAXIMUM_LENGTH, 10);

		// When their delegations are read.
		const atTheBound = delegationOf({ act: chainOfLevels(DELEGATION_CHAIN_MAXIMUM_LENGTH) });
		const pastTheBound = delegationOf({ act: chainOfLevels(DELEGATION_CHAIN_MAXIMUM_LENGTH + 1) });

		// Then 10 levels are recorded outermost first, and 11 are not recorded at all, never cut to 10.
		assert.deepEqual(atTheBound, {
			delegationChain: Array.from({ length: 10 }, (_, index) => `party-${String(index + 1)}`),
		});
		assert.deepEqual(pastTheBound, {});
	});

	test('gives no chain where act is a list or a string', () => {
		// Given tokens whose act is a list holding a party, and a string naming one.
		const readings = [{ act: [{ sub: 'mcp-server' }] }, { act: 'mcp-server' }].map((claims) =>
			delegationOf(claims),
		);

		// When their delegations are read.
		// Then neither records a chain.
		assert.deepEqual(
			readings,
			readings.map(() => ({})),
		);
	});

	test('gives no chain where an act nested in it is null, a list or a string', () => {
		// Given tokens whose first party nests an act that is null, a list and a string.
		const readings = [null, [{ sub: 'inner' }], 'inner'].map((act) => delegationOf({ act: { act, sub: 'outer' } }));

		// When their delegations are read.
		// Then none records a chain, the well-formed outer party included.
		assert.deepEqual(
			readings,
			readings.map(() => ({})),
		);
	});

	test('gives the client and the chain together where the token carries both', () => {
		// Given a token naming a client and a party.
		const claims = { act: { sub: 'mcp-server' }, azp: 'portal-test' };

		// When its delegation is read.
		const delegation = delegationOf(claims);

		// Then both are given.
		assert.deepEqual(delegation, { clientId: 'portal-test', delegationChain: ['mcp-server'] });
	});
});
