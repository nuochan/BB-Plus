import { logstr } from '../constants';
import {
	CreateTimelineTraversal,
	DeliverTimelineUser,
	isUsableTimelineUser,
	ProcessEntries,
} from './instructions';
import { collectUserResults, findEntryArrays } from './shape';

// X renames GraphQL operations and moves the "instructions" array between
// releases, which silently breaks the path-based parsers. This is the safety
// net: locate timeline entries by shape, then look for user results if the
// entries did not supply any usable users.
export function HandleGenericResponse(
	e: CustomEvent<BlueBlockerEvent>,
	body: unknown,
	config: CompiledConfig,
): void {
	const fromBlue = e?.detail?.parsedUrl?.[1] === 'BlueVerifiedFollowers';

	const inspect = CreateTimelineTraversal(config);
	const seen = new WeakSet<object>();
	let processed = 0;
	for (const entries of findEntryArrays(body, inspect)) {
		processed += ProcessEntries(entries, config, fromBlue, seen);
	}
	if (processed > 0) {
		return;
	}

	const users = collectUserResults(body, inspect, isUsableTimelineUser);
	for (const user of users.values()) {
		DeliverTimelineUser(user, config);
	}
	console.debug(logstr, `shape-based parser found ${users.size} user objects`);
}
