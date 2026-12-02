// Shape-based traversal helpers. Kept free of extension APIs so they can be
// exercised in plain Node tests.
//
// X changes GraphQL paths without notice. Instead of guessing where the
// "instructions" array lives, the fallback parser finds timeline entries and
// user objects by their shape.

const MaxDepth = 40;

export function isObject(value: unknown): value is Record<string, any> {
	return typeof value === 'object' && value !== null;
}

export function isEntryArray(value: unknown): value is any[] {
	return (
		Array.isArray(value) &&
		value.some(item =>
			isObject(item) && (isObject(item.content) || isObject(item.item) || isObject(item.itemContent))
		)
	);
}

type InspectNode = (node: Record<string, any>) => boolean;

function* walk(
	node: unknown,
	inspect: InspectNode,
	depth = 0,
): Generator<unknown> {
	if (depth > MaxDepth) {
		return;
	}
	if (Array.isArray(node)) {
		yield node;
		for (const item of node) {
			yield* walk(item, inspect, depth + 1);
		}
		return;
	}
	if (!isObject(node) || !inspect(node)) {
		return;
	}
	yield node;
	for (const value of Object.values(node)) {
		yield* walk(value, inspect, depth + 1);
	}
}

export function findEntryArrays(node: unknown, inspect: InspectNode = () => true): any[][] {
	const found: any[][] = [];
	for (const value of walk(node, inspect)) {
		if (isEntryArray(value)) {
			found.push(value);
		}
	}
	return found;
}

export function collectUserResults(
	node: unknown,
	inspect: InspectNode = () => true,
	accept: (user: BlueBlockerUser) => boolean = () => true,
): Map<string, BlueBlockerUser> {
	const found = new Map<string, BlueBlockerUser>();
	for (const value of walk(node, inspect)) {
		if (!isObject(value)) {
			continue;
		}
		const result = value.user_results?.result;
		if (result?.__typename === 'User' && typeof result.rest_id === 'string' && accept(result)) {
			found.set(result.rest_id, result);
		}
	}
	return found;
}
