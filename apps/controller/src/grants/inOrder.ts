/**
 * Runs a step for each item in turn, each after the one before has settled, on one connection, so
 * the first refusal in order is the one answered and nothing runs after it.
 *
 * @param items the items, in order.
 * @param step what runs for each.
 * @returns what each step gave, in order.
 */
export const inOrder = <Item, Result>(
	items: readonly Item[],
	step: (item: Item) => Promise<Result>,
): Promise<readonly Result[]> =>
	items.reduce<Promise<readonly Result[]>>(
		async (earlier, item) => [...(await earlier), await step(item)],
		Promise.resolve([]),
	);
