// Pure helpers for reading user objects across X's schema generations.
//
// X moved most of the user object out of `legacy` during 2025-2026:
//   * display name and handle  -> core.name / core.screen_name
//   * follower count           -> relationship_counts.followers
//   * relationship flags       -> relationship_perspectives.*
//   * verification             -> verification.verified_type
// Different surfaces migrate at different times, so every helper accepts both
// the old and the new location, and never throws on a missing optional field.
//
// This module deliberately imports nothing: it must be usable in plain Node
// tests without a browser or extension API present.

type VerificationFields = {
	is_blue_verified?: boolean;
	verified?: boolean;
	verified_type?: string;
};

function verification(user: BlueBlockerUser): VerificationFields | undefined {
	return user?.verification;
}

export function isBlueVerified(user: BlueBlockerUser): boolean {
	return (
		verification(user)?.is_blue_verified ??
		user?.is_blue_verified ??
		user?.legacy?.is_blue_verified ??
		false
	);
}

export function getVerifiedType(user: BlueBlockerUser): string {
	return verification(user)?.verified_type ?? user?.legacy?.verified_type ?? '';
}

export function getAffiliateLabelType(user: BlueBlockerUser): string {
	return user?.affiliates_highlighted_label?.label?.userLabelType ?? '';
}

export function getFollowersCount(user: BlueBlockerUser): number | undefined {
	const candidates = [
		user?.relationship_counts?.followers,
		user?.legacy?.followers_count,
		user?.public_metrics?.followers_count,
	];

	for (const count of candidates) {
		if (typeof count === 'number' && Number.isFinite(count)) {
			return count;
		}
	}

	return undefined;
}

// The old implementation compared `legacy.followers_count` directly, so when
// X dropped that field the comparison against `undefined` was always false and
// the "skip accounts over N followers" option silently stopped working.
export function exceedsFollowerThreshold(
	user: BlueBlockerUser,
	threshold: number | undefined,
): boolean {
	const count = getFollowersCount(user);
	return typeof threshold === 'number' && count !== undefined && count > threshold;
}

// The decision layer treats Business as blockable (subject to the affiliated
// toggle) and treats Government as blockable only when the user has turned the
// government-skip option off.
export function isBlockableVerifiedType(
	verifiedType: string,
	skipGovernment: boolean,
): boolean {
	if (verifiedType === 'Business') {
		return true;
	}
	if (verifiedType === 'Government') {
		return !skipGovernment;
	}
	return false;
}

export function getUserName(user: BlueBlockerUser) {
	const username = user?.core?.name || user?.legacy?.name;
	if (!username) {
		throw new Error(`Unable to get user name for user ${user?.rest_id}`);
	}

	return username;
}

export function getScreenName(user: BlueBlockerUser) {
	const screen_name = user?.core?.screen_name || user?.legacy?.screen_name;
	if (!screen_name) {
		throw new Error(`Unable to get screen name for user ${user?.rest_id}`);
	}

	return screen_name;
}

export function isFollowing(user: BlueBlockerUser): boolean {
	// relationship_perspectives is the current location; is_following and the
	// legacy flag cover other surfaces. An absent flag means "not known to be
	// followed", never a thrown error: throwing here aborted the whole response
	// parse and produced an error toast on every timeline load.
	return (
		user?.relationship_perspectives?.following ?? user?.is_following ?? user?.legacy?.following ?? false
	);
}

export function isFollowedBy(user: BlueBlockerUser): boolean {
	return (
		user?.relationship_perspectives?.followed_by ??
		user?.is_followed_by ??
		user?.legacy?.followed_by ??
		false
	);
}

export function isBlocking(user: BlueBlockerUser): boolean {
	return user?.relationship_perspectives?.blocking ?? user?.legacy?.blocking ?? false;
}

export function isMuting(user: BlueBlockerUser): boolean {
	return user?.relationship_perspectives?.muting ?? user?.legacy?.muting ?? false;
}
