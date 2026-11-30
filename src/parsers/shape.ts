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
		value.length > 0 &&
		value.every(item => isObject(item) && (isObject(item.content) || isObject(item.item)))
	);
}

export function findEntryArrays(node: unknown, found: any[][] = [], depth = 0): any[][] {
	if (depth > MaxDepth) {
		return found;
	}
	if (Array.isArray(node)) {
		if (isEntryArray(node)) {
			found.push(node);
		}
		for (const item of node) {
			findEntryArrays(item, found, depth + 1);
		}
		return found;
	}
	if (!isObject(node)) {
		return found;
	}
	for (const value of Object.values(node)) {
		findEntryArrays(value, found, depth + 1);
	}
	return found;
}

export function collectUserResults(
	node: unknown,
	found: Map<string, BlueBlockerUser> = new Map(),
	depth = 0,
): Map<string, BlueBlockerUser> {
	if (depth > MaxDepth) {
		return found;
	}
	if (Array.isArray(node)) {
		for (const item of node) {
			collectUserResults(item, found, depth + 1);
		}
		return found;
	}
	if (!isObject(node)) {
		return found;
	}
	const result = node.user_results?.result;
	if (result?.__typename === 'User' && typeof result.rest_id === 'string') {
		found.set(result.rest_id, result as BlueBlockerUser);
	}
	for (const value of Object.values(node)) {
		collectUserResults(value, found, depth + 1);
	}
	return found;
}
