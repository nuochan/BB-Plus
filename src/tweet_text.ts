// Pure helpers for reading tweet text across X's payload shapes.
//
// Long posts store their text under note_tweet, older payloads under
// legacy.full_text, and some results are wrapped in TweetWithVisibilityResults.
// The Grok rule must never throw because a text field is absent.

export function tweetText(tweet: any): string {
	const unwrapped =
		tweet?.__typename === 'TweetWithVisibilityResults' && tweet.tweet ? tweet.tweet : tweet;

	const parts = [
		unwrapped?.note_tweet?.note_tweet_results?.result?.text,
		unwrapped?.legacy?.full_text,
		unwrapped?.full_text,
	];

	return parts.filter((part): part is string => typeof part === 'string' && part.length > 0).join('\n');
}

// Matches an @grok mention only when it is not glued to another word or
// handle (so "email@grok.com" and "@grokbot" do not match).
export function mentionsGrok(text: string): boolean {
	return /(^|[^\w@])@grok\b/i.test(text);
}
