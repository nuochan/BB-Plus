import test from 'node:test';
import assert from 'node:assert/strict';

import { collectUserResults, findEntryArrays, isEntryArray } from '../src/parsers/shape.ts';

const tweetEntry = (userId: string) => ({
	content: {
		entryType: 'TimelineTimelineItem',
		itemContent: {
			itemType: 'TimelineTweet',
			tweet_results: {
				result: {
					__typename: 'Tweet',
					rest_id: 'tweet-' + userId,
					core: { user_results: { result: { __typename: 'User', rest_id: userId } } },
				},
			},
		},
	},
});

test('finds timeline entries no matter how deeply the instructions are nested', () => {
	const body = {
		data: {
			some: {
				renamed: {
					container: {
						instructions: [
							{
								type: 'TimelineAddEntries',
								entries: [tweetEntry('u1'), tweetEntry('u2')],
							},
						],
					},
				},
			},
		},
	};

	const arrays = findEntryArrays(body);
	assert.ok(arrays.length >= 1);
	assert.ok(arrays.some(entries => entries.length === 2));
});

test('finds module items as an entry array', () => {
	const moduleEntry = {
		content: {
			entryType: 'TimelineTimelineModule',
			items: [{ item: { itemContent: { itemType: 'TimelineTweet' } } }],
		},
	};

	const arrays = findEntryArrays({ instructions: [{ entries: [moduleEntry] }] });
	assert.ok(arrays.length >= 1);
	assert.ok(arrays.some(entries => entries.includes(moduleEntry)));
});

test('does not treat arbitrary objects as entries', () => {
	assert.equal(isEntryArray([{ foo: 'bar' }]), false);
	assert.equal(isEntryArray([]), false);
	assert.deepEqual(findEntryArrays({ a: 1, b: [{ c: 2 }] }), []);
});

test('collects user objects reachable from tweet and user results', () => {
	const body = {
		data: {
			user: { user_results: { result: { __typename: 'User', rest_id: 'u1' } } },
			thread: {
				tweet_results: {
					result: {
						core: { user_results: { result: { __typename: 'User', rest_id: 'u2' } } },
						quoted_status_result: {
							result: {
								core: {
									user_results: { result: { __typename: 'User', rest_id: 'u3' } },
								},
							},
						},
					},
				},
			},
		},
	};

	const users = collectUserResults(body);
	assert.deepEqual([...users.keys()].sort(), ['u1', 'u2', 'u3']);
});

test('skips unavailable users and de-duplicates by rest_id', () => {
	const body = {
		a: { user_results: { result: { __typename: 'UserUnavailable', message: 'gone' } } },
		b: { user_results: { result: { __typename: 'User', rest_id: 'u1' } } },
		c: { user_results: { result: { __typename: 'User', rest_id: 'u1' } } },
	};

	const users = collectUserResults(body);
	assert.deepEqual([...users.keys()], ['u1']);
});

test('ignores user-shaped objects that are not under user_results', () => {
	const body = { data: { thing: { __typename: 'User', rest_id: 'not-reachable' } } };
	assert.equal(collectUserResults(body).size, 0);
});
