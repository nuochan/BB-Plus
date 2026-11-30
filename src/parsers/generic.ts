import { logstr } from '../constants';
import { BlockBlueVerified } from '../shared';
import { ProcessEntries } from './instructions';
import { collectUserResults, findEntryArrays } from './shape';

// X renames GraphQL operations and moves the "instructions" array between
// releases, which silently breaks the path-based parsers. This is the safety
// net: locate timeline entries by shape, and fall back to every user attached
// to a tweet when no entries can be found.
export function HandleGenericResponse(
	e: CustomEvent<BlueBlockerEvent>,
	body: any,
	config: CompiledConfig,
): void {
	const fromBlue = e?.detail?.parsedUrl?.[1] === 'BlueVerifiedFollowers';

	const entryArrays = findEntryArrays(body);
	let processed = 0;
	for (const entries of entryArrays) {
		processed += ProcessEntries(entries, config, fromBlue);
	}
	if (processed > 0) {
		return;
	}

	const users = collectUserResults(body);
	for (const user of users.values()) {
		BlockBlueVerified(user, config).catch(error =>
			console.error(logstr, 'shape-based parser failed on a user object', error),
		);
	}
	console.debug(logstr, `shape-based parser found ${users.size} user objects`);
}
