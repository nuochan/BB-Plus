import { logstr } from '../constants';
import { BlockBlueVerified } from '../shared';
import { getScreenName, getUserName, isFollowing } from '../user_fields';
import { mentionsGrok, tweetText } from '../tweet_text';
import { isObject } from './shape';
// This file contains a bit of a special case for responses. many responses
// on twitter contain a shared type stored in an "instructions" key within
// the response body. since it doesn't match one specific request, it has
// its own file

// when parsing a timeline response body, these are the paths to navigate in the json to retrieve the "instructions" object
// the key to this object is the capture group from the request regex in inject.js
const InstructionsPaths: { [key: string]: string[][] } = {
	HomeLatestTimeline: [
		['data', 'home', 'home_timeline_urt', 'instructions']
	],
	HomeTimeline: [['data', 'home', 'home_timeline_urt', 'instructions']],
	SearchTimeline: [['data', 'search_by_raw_query', 'search_timeline', 'timeline', 'instructions']],
	Favoriters: [['data', 'favoriters_timeline', 'timeline', 'instructions']],
	Retweeters: [['data', 'retweeters_timeline', 'timeline', 'instructions']],
	UserTweets: [
		['data', 'user', 'result', 'timeline_v2', 'timeline', 'instructions'],
		['data', 'user', 'result', 'timeline', 'timeline', 'instructions']
	],
	Followers: [['data', 'user', 'result', 'timeline', 'timeline', 'instructions']],
	Following: [['data', 'user', 'result', 'timeline', 'timeline', 'instructions']],
	UserCreatorSubscriptions: [['data', 'user', 'result', 'timeline', 'timeline', 'instructions']],
	FollowersYouKnow: [['data', 'user', 'result', 'timeline', 'timeline', 'instructions']],
	BlueVerifiedFollowers: [['data', 'user', 'result', 'timeline', 'timeline', 'instructions']],
	TweetDetail: [['data', 'threaded_conversation_with_injections_v2', 'instructions']],
	ModeratedTimeline: [['data', 'tweet', 'result', 'timeline_response', 'timeline', 'instructions']],
	'search/adaptive.json': [['timeline', 'instructions']],
};
const IgnoredTimelineTypes = new Set([
	'TimelineTimelineCursor',
	// Community cards and the inline composer do not supply timeline authors.
	'TimelineCommunity',
	'TimelineTweetComposer',
	'TweetTombstone',
	'TweetUnavailable',
]);
const PromotedStrings = new Set(['suggest_promoted', 'Promoted', 'promoted']);

function isIgnoredTimelineObject(node: Record<string, any>): boolean {
	const type = node.itemType;
	return (
		(typeof type === 'string' && type !== 'TimelineTweet' && type !== 'TimelineUser') ||
		IgnoredTimelineTypes.has(node.entryType) ||
		IgnoredTimelineTypes.has(node.__typename)
	);
}

export function isUsableTimelineUser(user: unknown): user is BlueBlockerUser {
	if (
		!isObject(user) ||
		user.__typename !== 'User' ||
		typeof user.rest_id !== 'string' ||
		!user.rest_id.trim()
	) {
		return false;
	}
	try {
		const candidate = user as BlueBlockerUser;
		const name = getUserName(candidate);
		const screenName = getScreenName(candidate);
		return typeof name === 'string' && !!name.trim() &&
			typeof screenName === 'string' && !!screenName.trim();
	} catch {
		return false;
	}
}

function deliverUser(user: BlueBlockerUser, config: CompiledConfig): number {
	BlockBlueVerified(user, config).catch(error =>
		console.error(logstr, 'timeline parser failed on a user object', error),
	);
	return 1;
}

export function DeliverTimelineUser(
	user: unknown,
	config: CompiledConfig,
	fromBlue = false,
): number {
	if (!isUsableTimelineUser(user)) {
		return 0;
	}
	if (!fromBlue) {
		return deliverUser(user, config);
	}
	const candidate = { ...user, is_blue_verified: true };
	if (user.verification) {
		candidate.verification = { ...user.verification, is_blue_verified: true };
	}
	return deliverUser(candidate, config);
}

// Timeline rows come from an external GraphQL payload whose result can be
// either a Tweet or a visibility wrapper around one.
function unwrapTweet(tweet: any) {
	if (tweet?.tweet && (!tweet.__typename || tweet.__typename === 'TweetWithVisibilityResults')) {
		return tweet.tweet;
	}
	return tweet;
}

function deliverTweetAuthor(
	tweet: unknown,
	config: CompiledConfig,
	promoted: boolean,
	checkTweetFeatures: boolean,
): number {
	if (!isObject(tweet) || isIgnoredTimelineObject(tweet)) {
		return 0;
	}
	const user = tweet.core?.user_results?.result;
	if (!isUsableTimelineUser(user)) {
		return 0;
	}
	const checkFeatures = checkTweetFeatures && tweet.__typename === 'Tweet';
	const usesBlue =
		checkFeatures &&
		(tweet.note_tweet?.is_expandable === true ||
			typeof tweet.edit_control?.edit_tweet_ids?.initial_tweet_id === 'string');
	const usesGrok = checkFeatures && mentionsGrok(tweetText(tweet));
	return deliverUser({
		...user,
		promoted_tweet: promoted,
		is_blue_verified: user.is_blue_verified || usesBlue,
		used_blue: usesBlue,
		used_grok: usesGrok,
	}, config);
}

function parseTimelineTweet(
	item: Record<string, any>,
	itemContent: Record<string, any>,
	config: CompiledConfig,
): number {
	const tweet = unwrapTweet(itemContent.tweet_results?.result);
	if (isObject(tweet) && isIgnoredTimelineObject(tweet)) {
		return 0;
	}
	const promoted =
		itemContent.promotedMetadata !== undefined ||
		PromotedStrings.has(item.clientEventInfo?.component) ||
		PromotedStrings.has(item.clientEventInfo?.details?.timelinesDetails?.injectionType);

	// Ads can supply the advertiser separately from the author.
	let processed = DeliverTimelineUser(itemContent.promotedMetadata?.advertiser_results?.result, config);
	const following = isFollowing(tweet?.core?.user_results?.result);
	if (!config.skipFollowingQrts || !following) {
		const referencedTweet =
			tweet?.quoted_status_result?.result || tweet?.legacy?.retweeted_status_result?.result;
		// The referenced tweet supplies another author. Feature detection uses the timeline tweet.
		processed += deliverTweetAuthor(unwrapTweet(referencedTweet), config, promoted, false);
	}
	return processed + deliverTweetAuthor(tweet, config, promoted, true);
}

function processItem(
	item: unknown,
	config: CompiledConfig,
	fromBlue: boolean,
	seen: WeakSet<object>,
): number {
	if (!isObject(item) || isIgnoredTimelineObject(item)) {
		return 0;
	}
	const itemContent = item.itemContent ?? item.item?.itemContent;
	if (!isObject(itemContent) || seen.has(itemContent) || isIgnoredTimelineObject(itemContent)) {
		return 0;
	}
	seen.add(itemContent);
	if ((itemContent.itemType ?? itemContent.__typename) === 'TimelineUser') {
		return DeliverTimelineUser(itemContent.user_results?.result, config, fromBlue);
	}
	return parseTimelineTweet(item, itemContent, config);
}

function processModuleItems(
	items: unknown,
	config: CompiledConfig,
	fromBlue: boolean,
	seen: WeakSet<object>,
): number {
	if (!Array.isArray(items)) {
		return 0;
	}
	let processed = 0;
	for (const item of items) {
		if (isObject(item) && !isIgnoredTimelineObject(item)) {
			processed += processItem(item.item ?? item, config, fromBlue, seen);
		}
	}
	return processed;
}

// The shape scan can encounter the same module items through their parent
// entry and through the items array. Count each usable user in a row once.
export function ProcessEntries(
	entries: unknown,
	config: CompiledConfig,
	fromBlue = false,
	seen = new WeakSet<object>(),
): number {
	if (!Array.isArray(entries)) {
		return 0;
	}
	let processed = 0;
	for (const entry of entries) {
		if (!isObject(entry) || isIgnoredTimelineObject(entry)) {
			continue;
		}
		const content = entry.content ?? entry.item?.content ?? entry.item ?? entry;
		if (!isObject(content) || isIgnoredTimelineObject(content)) {
			continue;
		}
		const entryType = content.entryType ?? content.__typename;
		if (entryType === 'TimelineTimelineModule') {
			processed += processModuleItems(content.items, config, fromBlue, seen);
		} else if (entryType === 'TimelineTimelineItem' || !entryType) {
			processed += processItem(content, config, fromBlue, seen);
		}
	}
	return processed;
}

export function HandleInstructionsResponse(
	e: CustomEvent<BlueBlockerEvent>,
	body: unknown,
	config: CompiledConfig,
): number {
	const operation = e.detail.parsedUrl[1];
	const fromBlue = operation === 'BlueVerifiedFollowers';
	for (const path of InstructionsPaths[operation] ?? []) {
		let instructions = body;
		for (const key of path) {
			instructions = isObject(instructions) ? instructions[key] : undefined;
		}
		if (!Array.isArray(instructions)) {
			continue;
		}
		const seen = new WeakSet<object>();
		let processed = 0;
		for (const instruction of instructions) {
			if (instruction?.type === 'TimelineAddEntries') {
				processed += ProcessEntries(instruction.entries, config, fromBlue, seen);
			} else if (instruction?.type === 'TimelineAddToModule') {
				processed += processModuleItems(instruction.moduleItems, config, fromBlue, seen);
			}
		}
		if (processed > 0) {
			return processed;
		}
	}
	return 0;
}

// Exclude the same subtrees in the shape and raw user passes. In particular, a
// followed author's missing profile fields must not expose a skipped repost.
export function CreateTimelineTraversal(config: CompiledConfig) {
	const excluded = new WeakSet<object>();
	return (node: Record<string, any>): boolean => {
		if (excluded.has(node) || isIgnoredTimelineObject(node)) {
			return false;
		}
		if (config.skipFollowingQrts && isFollowing(node.core?.user_results?.result)) {
			const quote = node.quoted_status_result;
			const retweet = node.legacy?.retweeted_status_result;
			if (isObject(quote)) {
				excluded.add(quote);
			}
			if (isObject(retweet)) {
				excluded.add(retweet);
			}
		}
		return true;
	};
}
