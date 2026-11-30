import test from 'node:test';
import assert from 'node:assert/strict';

import { mentionsGrok, tweetText } from '../src/tweet_text.ts';

test('reads legacy full text', () => {
	assert.equal(tweetText({ __typename: 'Tweet', legacy: { full_text: 'hello @grok' } }), 'hello @grok');
});

test('reads note_tweet text for long posts', () => {
	const tweet = {
		__typename: 'Tweet',
		legacy: { full_text: 'truncated…' },
		note_tweet: { note_tweet_results: { result: { text: 'the whole long post' } } },
	};
	assert.equal(tweetText(tweet), 'the whole long post\ntruncated…');
});

test('unwraps TweetWithVisibilityResults', () => {
	const tweet = {
		__typename: 'TweetWithVisibilityResults',
		tweet: { __typename: 'Tweet', legacy: { full_text: 'wrapped text' } },
	};
	assert.equal(tweetText(tweet), 'wrapped text');
});

test('missing text fields do not throw', () => {
	assert.equal(tweetText({ __typename: 'Tweet' }), '');
	assert.equal(tweetText(null), '');
	assert.equal(tweetText(undefined), '');
});

test('matches a bare or embedded @grok mention', () => {
	assert.equal(mentionsGrok('@grok what do you think?'), true);
	assert.equal(mentionsGrok('ask @grok about it'), true);
	assert.equal(mentionsGrok('@Grok'), true);
});

test('does not match glued handles or addresses', () => {
	assert.equal(mentionsGrok('email@grok.com'), false);
	assert.equal(mentionsGrok('@grokbot is not grok'), false);
	assert.equal(mentionsGrok('grok is a model'), false);
	assert.equal(mentionsGrok(''), false);
});
