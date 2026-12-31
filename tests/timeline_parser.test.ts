import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';

// Load the content entry point and its real parsers. Replace only the browser
// startup and the side effect at the rule engine boundary.
const users: BlueBlockerUser[] = [];
const headers: unknown[] = [];
const messages: RuntimeMessage[] = [];
let startupConsentVersion = 1;
let skipFollowingQrts = false;
Object.assign(globalThis, {
	document: new EventTarget(),
	window: new EventTarget(),
	chrome: {
		runtime: {
			onMessage: { addListener() {} },
			sendMessage: async (message: RuntimeMessage) => {
				messages.push(message);
				return { status: 'SUCCESS' };
			},
		},
		storage: {
			local: {
				get: async () => ({ startupConsentVersion, canLoad: true }),
				set: async (items: unknown) => assert.fail(JSON.stringify(items)),
			},
			sync: { get: async (defaults: Config) => ({ ...defaults, skipFollowingQrts, silentMode: true }) },
		},
	},
	recordTimelineUser: (user: BlueBlockerUser) => users.push(user),
	recordTimelineHeaders: (value: unknown) => headers.push(value),
});

const hooks = registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === '../shared') {
			return {
				url:
					'data:text/javascript,' +
					encodeURIComponent(
						'export const BlockBlueVerified = async user => globalThis.recordTimelineUser(user);' +
							'export const SetHeaders = async headers => globalThis.recordTimelineHeaders(headers);' +
							'export const hasCurrentSession = () => false; export const clearActionHeaders = () => {};' +
							'export const UnblockCache = new Set();',
					),
				shortCircuit: true,
			};
		}
		if (specifier === './startup') {
			return { url: 'data:text/javascript,export const responseBridge = { event: "bbPlusTimelineFixture", transport: "dom" };', shortCircuit: true };
		}
		// This repository uses extensionless imports in its Vite sources.
		if (specifier.startsWith('.') && !specifier.endsWith('.ts')) {
			return nextResolve(specifier + '.ts', context);
		}
		return nextResolve(specifier, context);
	},
});
await import('../src/content/index.ts');
hooks.deregister();

const result = (id: string, fields = {}) => ({
	__typename: 'User',
	rest_id: id,
	core: { name: 'Test ' + id, screen_name: 'test_' + id },
	...fields,
});

const userItem = (user: object) => ({
	itemType: 'TimelineUser',
	user_results: { result: user },
});

const tweetResult = (user: object, fields = {}) => ({
	__typename: 'Tweet',
	core: { user_results: { result: user } },
	...fields,
});

const tweetItem = (tweet: object) => ({
	itemType: 'TimelineTweet',
	tweet_results: { result: tweet },
});

const entry = (itemContent: object) => ({
	content: { entryType: 'TimelineTimelineItem', itemContent },
});

const moduleEntry = (...items: object[]) => ({
	content: {
		entryType: 'TimelineTimelineModule',
		items: items.map(itemContent => ({ item: { itemContent } })),
	},
});

const addEntries = (...entries: unknown[]) => ({ type: 'TimelineAddEntries', entries });
const home = (...instructions: unknown[]) => ({
	data: { home: { home_timeline_urt: { instructions } } },
});

async function receive(operation: string, body: unknown) {
	users.length = 0;
	headers.length = 0;
	document.dispatchEvent(
		new CustomEvent('bbPlusTimelineFixture', {
			detail: { parsedUrl: ['', operation], status: 200, request: { headers: {} }, body },
		}),
	);
	await setImmediate();
	return users.map(user => user.rest_id);
}

test('delivers both a timeline user and a user inside a module to the rule engine', async () => {
	const body = {
		...home(
			addEntries(
				entry(userItem(result('direct'))),
				moduleEntry(
					userItem(
						result('module', {
							core: undefined,
							legacy: { name: 'Legacy Module', screen_name: 'legacy_module' },
						}),
					),
				),
			),
		),
		moved: { user_results: { result: result('raw') } },
	};
	assert.deepEqual(await receive('HomeTimeline', body), ['direct', 'module']);
});

test('tries later named instructions after a malformed module', async () => {
	const body = {
		...home(addEntries({ content: { entryType: 'TimelineTimelineModule', items: {} } }), {
			type: 'TimelineAddToModule',
			moduleItems: [{ itemContent: userItem(result('later')) }],
		}),
		moved: { instructions: [addEntries(entry(userItem(result('lower_priority'))))] },
	};
	assert.deepEqual(await receive('HomeTimeline', body), ['later']);
});

test('passes reply authors to the rule engine after processing the main post', async () => {
	const body = {
		data: {
			threaded_conversation_with_injections_v2: {
				instructions: [
					addEntries(entry(tweetItem(tweetResult(result('post_author'))))),
					{
						type: 'TimelineAddToModule',
						moduleItems: [129, 300].map(count => ({
							item: {
								itemContent: tweetItem(
									tweetResult(
										result(`reply_${count}`, {
											is_blue_verified: true,
											relationship_counts: { followers: count },
										}),
									),
								),
							},
						})),
					},
				],
			},
		},
	};

	assert.deepEqual(await receive('TweetDetail', body), ['post_author', 'reply_129', 'reply_300']);
});

test('an unrecognized item type cannot enter the queue or suppress a later named instruction', async () => {
	const unsupported = entry({ ...tweetItem(tweetResult(result('unexpected'))), itemType: 'TimelineOther' });
	const body = home(addEntries(unsupported), addEntries(entry(userItem(result('later')))));
	assert.deepEqual(await receive('HomeTimeline', body), ['later']);
});

test('raw fallback does not recover authors from unrecognized item types', async () => {
	const unsupported = entry({ ...tweetItem(tweetResult(result('unexpected'))), itemType: 'TimelineOther' });
	const body = { ...home(addEntries(unsupported)), moved: { user_results: { result: result('raw') } } };
	assert.deepEqual(await receive('HomeTimeline', body), ['raw']);
});

test('tries the next named instructions path when the first contains no usable users', async () => {
	const body = {
		data: {
			user: {
				result: {
					timeline_v2: {
						timeline: { instructions: [addEntries(entry(userItem(result(''))))] },
					},
					timeline: {
						timeline: { instructions: [addEntries(entry(userItem(result('legacy'))))] },
					},
				},
			},
		},
		moved: { instructions: [addEntries(entry(userItem(result('lower_priority'))))] },
	};
	assert.deepEqual(await receive('UserTweets', body), ['legacy']);
});

test('finds moved entries despite malformed named and mixed entry containers', async () => {
	const body = {
		...home(null, { type: 'TimelineAddEntries', entries: { length: 1 } }),
		moved: {
			instructions: [
				addEntries(
					null,
					entry(
						tweetItem(
							tweetResult(result('moved'), {
								legacy: { full_text: '@grok check this' },
							}),
						),
					),
				),
			],
		},
	};
	assert.deepEqual(await receive('HomeTimeline', body), ['moved']);
	assert.equal(users[0].used_grok, true);
});

test('falls back to raw user results after both structured passes yield zero usable rows', async () => {
	const body = {
		...home(
			addEntries(
				entry(userItem({ __typename: 'UserUnavailable', rest_id: 'unavailable' })),
				entry(userItem(result(''))),
				entry(userItem({ __typename: 'User', rest_id: 'nameless' })),
				moduleEntry(),
			),
		),
		moved: { user_results: { result: result('raw') } },
		incompleteCopy: { user_results: { result: { __typename: 'User', rest_id: 'raw' } } },
	};
	assert.deepEqual(await receive('HomeTimeline', body), ['raw']);
	assert.deepEqual(await receive('RenamedUserTimeline', body), ['raw']);
});

test('uses module items once and stops before the raw fallback when structured users exist', async () => {
	const body = {
		data: {
			hidden: { user_results: { result: result('raw') } },
			moved: { instructions: [addEntries(moduleEntry(userItem(result('module'))))] },
		},
	};
	assert.deepEqual(await receive('RenamedUserTimeline', body), ['module']);
});

test('retains BlueVerifiedFollowers verification when its results move out of the named path', async () => {
	const itemContent = userItem(
		result('blue', {
			verification: { is_blue_verified: false },
		}),
	);
	const body = {
		moved: { instructions: [{ type: 'TimelineAddToModule', moduleItems: [{ itemContent }] }] },
	};
	assert.deepEqual(await receive('BlueVerifiedFollowers', body), ['blue']);
	assert.equal(users[0].verification?.is_blue_verified, true);
});

test('raw fallback excludes followed repost or quote targets, tombstones and community cards', async () => {
	skipFollowingQrts = true;
	try {
		const following = { __typename: 'User', relationship_perspectives: { following: true } };
		const quote = tweetResult(result('quote'));
		const retweet = tweetResult(result('retweet'));
		const body = {
			...home(
				addEntries(
					entry(
						tweetItem({
							__typename: 'TweetWithVisibilityResults',
							tweet: tweetResult(following, {
								quoted_status_result: { result: quote },
							}),
						}),
					),
					entry(
						tweetItem(
							tweetResult(following, {
								legacy: { retweeted_status_result: { result: retweet } },
							}),
						),
					),
					entry(
						tweetItem({
							...tweetResult(result('deleted')),
							__typename: 'TweetTombstone',
						}),
					),
					entry({ ...userItem(result('community')), itemType: 'TimelineCommunity' }),
				),
			),
			moved: { user_results: { result: result('raw') } },
		};
		assert.deepEqual(await receive('HomeTimeline', body), ['raw']);
	} finally {
		skipFollowingQrts = false;
	}
});

test('passes ordinary repost targets and tweet annotations to the rule engine', async () => {
	const body = home(
		addEntries(
			entry(
				tweetItem(
					tweetResult(result('author'), {
						note_tweet: { is_expandable: true },
						legacy: {
							retweeted_status_result: { result: tweetResult(result('reposted')) },
						},
					}),
				),
			),
		),
	);
	assert.deepEqual(await receive('HomeTimeline', body), ['reposted', 'author']);
	assert.equal(users[1].used_blue, true);
});

test('consent gates all timeline parser routes and header handling', async () => {
	startupConsentVersion = 0;
	try {
		const body = { moved: { user_results: { result: result('raw') } } };
		assert.deepEqual(await receive('HomeTimeline', body), []);
		assert.deepEqual(await receive('RenamedUserTimeline', body), []);
		assert.equal(headers.length, 0);
	} finally {
		startupConsentVersion = 1;
	}
});

test('native reversals report the endpoint action even for an already safelisted fixture', async () => {
	const user = { id_str: '812', screen_name: 'reversal_fixture' };
	await receive('mutes/users/destroy.json', user);
	await receive('blocks/destroy.json', user);
	assert.deepEqual(messages.filter(message => message.action === 'remove_user_from_history'), [
		{ action: 'remove_user_from_history', data: { user_id: '812', action: 'mute' } },
		{ action: 'remove_user_from_history', data: { user_id: '812', action: 'block' } },
	]);
	assert.equal(messages.filter(message => message.action === 'change_safelist').length, 1);
});

test('search typeahead tolerates missing social_context and preserves flags when present', async () => {
	const body = {
		users: [
			{
				id_str: '901',
				name: 'No Context',
				screen_name: 'no_ctx',
				verified: false,
				ext_is_blue_verified: true,
			},
			{
				id_str: '902',
				name: 'With Context',
				screen_name: 'with_ctx',
				verified: false,
				ext_is_blue_verified: true,
				social_context: { followed_by: true, following: true },
			},
		],
	};
	assert.deepEqual(await receive('search/typeahead.json', body), ['901', '902']);
	assert.equal(users[0].legacy.followed_by, false);
	assert.equal(users[0].legacy.following, false);
	assert.equal(users[1].legacy.followed_by, true);
	assert.equal(users[1].legacy.following, true);
});

test('legacy timeline parser ignores missing globalObjects.users and delivers valid users', async () => {
	assert.deepEqual(await receive('timeline/home.json', {}), []);
	assert.deepEqual(await receive('timeline/home.json', { globalObjects: {} }), []);
	assert.deepEqual(await receive('search/adaptive.json', { globalObjects: { users: null } }), []);
	assert.deepEqual(
		await receive('timeline/home.json', {
			globalObjects: {
				users: {
					'903': {
						name: 'Legacy User',
						screen_name: 'legacy_user',
						verified: false,
						ext_is_blue_verified: true,
						blocking: false,
						followed_by: false,
						following: false,
						followers_count: 10,
					},
				},
			},
		}),
		['903'],
	);
});
