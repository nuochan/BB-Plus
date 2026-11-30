// URL and header helpers for the injected page hook. Pure functions, kept
// separate so they can be unit-tested without a browser page.

// GraphQL endpoint shape: /i/api/graphql/<query id>/<operation name>?...
const GraphQLOperation =
	/^https?:\/\/(?:\w+\.)?(?:twitter|x)\.com\/i\/api\/graphql\/[\w-]+\/([A-Za-z0-9_]+)(?:[?#]|$)/;

// Legacy REST endpoints still used by older clones and by tweetdeck.
const LegacyEndpoint =
	/^https?:\/\/(?:\w+\.)?(?:twitter|x)\.com\/(?:[\w/.-]+\/)?(timeline\/home\.json|search\/adaptive\.json|search\/typeahead\.json|blocks\/destroy\.json|mutes\/users\/destroy\.json|recommendations\.json)(?:[?#]|$)/;

// Only clone payloads for operations that can contain users or tweets.
const InterestingOperation =
	/(Timeline|Tweets|TweetDetail|TweetResult|Followers|Following|Favoriters|Retweeters|UserCreatorSubscriptions|FollowersYouKnow|Search|BlueVerified|UserBy|List|Community)/;

export function absoluteUrl(rawUrl: string, base = 'https://x.com'): string {
	try {
		return new URL(rawUrl, base).toString();
	} catch {
		return String(rawUrl ?? '');
	}
}

export function matchEndpoint(rawUrl: string): RegExpExecArray | null {
	const url = absoluteUrl(String(rawUrl ?? ''));
	const graphql = GraphQLOperation.exec(url);
	if (graphql && InterestingOperation.test(graphql[1])) {
		return graphql;
	}
	return LegacyEndpoint.exec(url);
}

export function collectHeaders(
	input: RequestInfo | URL,
	init?: RequestInit,
): { [k: string]: string } {
	const headers: { [k: string]: string } = {};
	const add = (source: HeadersInit | undefined) => {
		if (!source) {
			return;
		}
		if (source instanceof Headers) {
			source.forEach((value, key) => (headers[key.toLowerCase()] = value));
		} else if (Array.isArray(source)) {
			source.forEach(([key, value]) => (headers[key.toLowerCase()] = String(value)));
		} else {
			Object.entries(source).forEach(
				([key, value]) => (headers[key.toLowerCase()] = String(value)),
			);
		}
	};

	if (typeof input === 'object' && input !== null && 'headers' in input) {
		add((input as Request).headers);
	}
	add(init?.headers);
	return headers;
}
