import test from 'node:test';
import assert from 'node:assert/strict';

import { collectHeaders, matchEndpoint } from '../src/injected/match.ts';

test('matches current GraphQL timeline operations', () => {
	const match = matchEndpoint(
		'https://x.com/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D&features=%7B%7D',
	);
	assert.ok(match);
	assert.equal(match[1], 'HomeTimeline');
});

test('matches renamed but timeline-shaped operations', () => {
	for (const operation of [
		'HomeLatestTimeline',
		'UserTweets',
		'UserTweetsAndReplies',
		'TweetDetail',
		'TweetResultByRestId',
		'SearchTimeline',
		'BlueVerifiedFollowers',
		'FollowersYouKnow',
		'UserByScreenName',
		'ListLatestTweetsTimeline',
		'CommunityTweetsTimeline',
	]) {
		const match = matchEndpoint(
			`https://twitter.com/i/api/graphql/query-id/${operation}?variables=%7B%7D`,
		);
		assert.ok(match, `expected ${operation} to match`);
		assert.equal(match[1], operation);
	}
});

test('does not match unrelated GraphQL operations', () => {
	assert.equal(matchEndpoint('https://x.com/i/api/graphql/abc/DeleteTweet'), null);
	assert.equal(matchEndpoint('https://x.com/i/api/graphql/abc/Settings'), null);
});

test('matches legacy REST endpoints', () => {
	const typeahead = matchEndpoint('https://x.com/i/api/1.1/search/typeahead.json?q=test');
	assert.ok(typeahead);
	assert.equal(typeahead[1], 'search/typeahead.json');

	const destroy = matchEndpoint('https://x.com/i/api/1.1/blocks/destroy.json');
	assert.ok(destroy);
	assert.equal(destroy[1], 'blocks/destroy.json');
});

test('ignores other hosts and ordinary pages', () => {
	assert.equal(matchEndpoint('https://example.com/i/api/graphql/abc/HomeTimeline'), null);
	assert.equal(matchEndpoint('https://x.com/home'), null);
	assert.equal(matchEndpoint(''), null);
});

test('resolves relative API URLs against the page origin', () => {
	const match = matchEndpoint('/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D');
	assert.ok(match);
	assert.equal(match[1], 'HomeTimeline');
});

test('collects headers from plain objects, Headers and tuples', () => {
	assert.deepEqual(collectHeaders('https://x.com/', { headers: { Authorization: 'Bearer a' } }), {
		authorization: 'Bearer a',
	});

	assert.deepEqual(
		collectHeaders('https://x.com/', { headers: new Headers({ 'X-Csrf-Token': 'token' }) }),
		{ 'x-csrf-token': 'token' },
	);

	assert.deepEqual(collectHeaders('https://x.com/', { headers: [['Accept', 'text/html']] }), {
		accept: 'text/html',
	});
});

test('collects headers from a Request object', () => {
	const request = new Request('https://x.com/i/api/graphql/x/HomeTimeline', {
		headers: { Authorization: 'Bearer b', 'x-twitter-auth-type': 'OAuth2Session' },
	});
	assert.deepEqual(collectHeaders(request), {
		authorization: 'Bearer b',
		'x-twitter-auth-type': 'OAuth2Session',
	});
});
