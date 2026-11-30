import test from 'node:test';
import assert from 'node:assert/strict';

import {
	exceedsFollowerThreshold,
	getAffiliateLabelType,
	getFollowersCount,
	getScreenName,
	getUserName,
	getVerifiedType,
	isBlockableVerifiedType,
	isBlocking,
	isBlueVerified,
	isFollowedBy,
	isFollowing,
	isMuting,
} from '../src/user_fields.ts';

test('reads the current (2026) user shape', () => {
	const user = {
		__typename: 'User',
		rest_id: '1',
		is_blue_verified: true,
		core: { name: 'New Name', screen_name: 'newhandle' },
		relationship_counts: { followers: 42, following: 7 },
		relationship_perspectives: { following: false, followed_by: true },
		verification: { verified: true, verified_type: 'Business' },
	};

	assert.equal(isBlueVerified(user), true);
	assert.equal(getFollowersCount(user), 42);
	assert.equal(getUserName(user), 'New Name');
	assert.equal(getScreenName(user), 'newhandle');
	assert.equal(isFollowing(user), false);
	assert.equal(isFollowedBy(user), true);
	assert.equal(getVerifiedType(user), 'Business');
	assert.equal(exceedsFollowerThreshold(user, 41), true);
	assert.equal(exceedsFollowerThreshold(user, 42), false);
});

test('reads the pre-2026 legacy user shape', () => {
	const user = {
		__typename: 'User',
		rest_id: '2',
		is_blue_verified: true,
		legacy: {
			name: 'Old Name',
			screen_name: 'oldhandle',
			following: true,
			followed_by: false,
			blocking: false,
			muting: false,
			followers_count: 5000,
			verified_type: 'Business',
		},
	};

	assert.equal(getFollowersCount(user), 5000);
	assert.equal(getUserName(user), 'Old Name');
	assert.equal(getScreenName(user), 'oldhandle');
	assert.equal(isFollowing(user), true);
	assert.equal(isFollowedBy(user), false);
	assert.equal(isBlocking(user), false);
	assert.equal(isMuting(user), false);
	assert.equal(getVerifiedType(user), 'Business');
	assert.equal(exceedsFollowerThreshold(user, 4999), true);
	assert.equal(exceedsFollowerThreshold(user, 5000), false);
});

test('a payload without legacy fields does not throw and does not skip', () => {
	// This is the regression behind "skip users with X followers stopped
	// working": legacy.followers_count vanished, the comparison against
	// undefined was always false, and every blue account was blocked.
	const user = { __typename: 'User', rest_id: '3' };

	assert.equal(isBlueVerified(user), false);
	assert.equal(getFollowersCount(user), undefined);
	assert.equal(isFollowing(user), false);
	assert.equal(isFollowedBy(user), false);
	assert.equal(isBlocking(user), false);
	assert.equal(isMuting(user), false);
	assert.equal(exceedsFollowerThreshold(user, 0), false);
	assert.throws(() => getUserName(user));
});

test('verification object is preferred over the top-level flag', () => {
	const user = {
		__typename: 'User',
		rest_id: '4',
		is_blue_verified: false,
		verification: { is_blue_verified: true, verified_type: 'Government' },
	};

	assert.equal(isBlueVerified(user), true);
	assert.equal(getVerifiedType(user), 'Government');
});

test('relationship_perspectives is preferred over stale legacy flags', () => {
	const user = {
		__typename: 'User',
		rest_id: '5',
		relationship_perspectives: { following: false, followed_by: true },
		legacy: { following: true, followed_by: false },
	};

	assert.equal(isFollowing(user), false);
	assert.equal(isFollowedBy(user), true);
});

test('top-level relationship flags remain supported', () => {
	const user = {
		__typename: 'User',
		rest_id: '6',
		is_following: true,
		is_followed_by: true,
	};

	assert.equal(isFollowing(user), true);
	assert.equal(isFollowedBy(user), true);
});

test('public_metrics is the last-resort follower source', () => {
	const user = {
		__typename: 'User',
		rest_id: '7',
		public_metrics: { followers_count: 2_000_000 },
	};

	assert.equal(getFollowersCount(user), 2_000_000);
	assert.equal(exceedsFollowerThreshold(user, 1_000_000), true);
});

test('government verification is blockable only when the skip option is off', () => {
	assert.equal(isBlockableVerifiedType('Government', true), false);
	assert.equal(isBlockableVerifiedType('Government', false), true);
	assert.equal(isBlockableVerifiedType('Business', true), true);
	assert.equal(isBlockableVerifiedType('Business', false), true);
	assert.equal(isBlockableVerifiedType('', false), false);
	assert.equal(isBlockableVerifiedType('Other', false), false);
});

test('affiliate labels come from the top-level label object', () => {
	const user = {
		__typename: 'User',
		rest_id: '8',
		affiliates_highlighted_label: { label: { userLabelType: 'Business' } },
	};

	assert.equal(getAffiliateLabelType(user), 'Business');
	assert.equal(getAffiliateLabelType({ __typename: 'User', rest_id: '9' }), '');
});

test('non-finite follower counts are ignored', () => {
	const user = {
		__typename: 'User',
		rest_id: '10',
		relationship_counts: { followers: Number.NaN },
		legacy: { followers_count: 1234 },
	};

	assert.equal(getFollowersCount(user), 1234);
});
