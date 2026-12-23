import { en } from './en';
import type { MessageKey } from './en';
import { zhHans } from './zh-Hans';

export { en, zhHans };
export type { MessageKey };

export type LanguagePreference = 'auto' | 'en' | 'zh-Hans';
export type SupportedLocale = 'en' | 'zh-Hans';

export const DefaultLanguage: LanguagePreference = 'auto';

export const catalogs: Record<SupportedLocale, Record<MessageKey, string>> = {
	en,
	'zh-Hans': zhHans,
};

const ReasonExternalCode = -1;
const ReasonKeyByCode: Record<number, MessageKey> = {
	0: 'reason.0',
	1: 'reason.1',
	2: 'reason.2',
	3: 'reason.3',
	4: 'reason.4',
	5: 'reason.5',
	6: 'reason.6',
	7: 'reason.7',
	8: 'reason.8',
};

export function normalizeLanguagePreference(value: unknown): LanguagePreference {
	if (value === 'en' || value === 'zh-Hans' || value === 'auto') {
		return value;
	}
	return DefaultLanguage;
}

function classifyLocaleTag(rawTag: string): SupportedLocale | null {
	const tag = rawTag.trim().toLowerCase().replace(/_/g, '-');
	if (!tag) return null;

	if (
		tag === 'zh-hans' ||
		tag.startsWith('zh-hans-') ||
		tag === 'zh-cn' ||
		tag.startsWith('zh-cn-') ||
		tag === 'zh-sg' ||
		tag.startsWith('zh-sg-')
	) {
		return 'zh-Hans';
	}

	if (
		tag === 'en' ||
		tag.startsWith('en-') ||
		tag === 'zh-hant' ||
		tag.startsWith('zh-hant-') ||
		tag === 'zh-tw' ||
		tag.startsWith('zh-tw-') ||
		tag === 'zh-hk' ||
		tag.startsWith('zh-hk-') ||
		tag === 'zh-mo' ||
		tag.startsWith('zh-mo-')
	) {
		return 'en';
	}

	return null;
}

export function resolveLocale(
	preference: unknown,
	browserLocales?: readonly (string | undefined | null)[] | string | null,
): SupportedLocale {
	const normalized = normalizeLanguagePreference(preference);
	if (normalized === 'en' || normalized === 'zh-Hans') {
		return normalized;
	}

	const tags =
		typeof browserLocales === 'string'
			? [browserLocales]
			: Array.isArray(browserLocales)
				? browserLocales
				: [];

	for (const raw of tags) {
		if (typeof raw !== 'string') continue;
		const matched = classifyLocaleTag(raw);
		if (matched !== null) {
			return matched;
		}
	}

	return 'en';
}

export function formatMessage(
	template: string,
	params?: Record<string, string | number>,
): string {
	if (!params) return template;
	return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (full, name: string) => {
		if (Object.prototype.hasOwnProperty.call(params, name)) {
			return String(params[name]);
		}
		return full;
	});
}

export function t(
	locale: SupportedLocale,
	key: MessageKey,
	params?: Record<string, string | number>,
): string {
	const table = catalogs[locale] ?? en;
	const template = table[key] ?? en[key];
	return formatMessage(template, params);
}

export function formatReason(
	locale: SupportedLocale,
	reason: number,
	externalReason?: string | null,
): string {
	const trimmed = externalReason?.trim();
	if (trimmed) return trimmed;
	if (reason === ReasonExternalCode) {
		return t(locale, 'reason.externalRequest');
	}
	const key = ReasonKeyByCode[reason];
	return key ? t(locale, key) : t(locale, 'reason.unavailable');
}

export function formatHistorySummaryReason(locale: SupportedLocale, reason: number): string {
	if (reason === ReasonExternalCode) {
		return t(locale, 'reason.externalExtension');
	}
	const key = ReasonKeyByCode[reason];
	return key ? t(locale, key) : t(locale, 'reason.unavailable');
}

export function formatHistoryTimestamp(date: Date, locale: SupportedLocale): string {
	if (locale === 'zh-Hans') {
		const datePart = date
			.toLocaleDateString('zh-CN', {
				year: 'numeric',
				month: 'short',
				day: 'numeric',
			})
			.replace(`${new Date().getFullYear()}年`, '');
		return `${datePart} ${date.toLocaleTimeString('zh-CN', { hour12: false })}`;
	}
	return (
		date
			.toLocaleDateString('en', {
				year: 'numeric',
				month: 'short',
				day: 'numeric',
			})
			.replace(`, ${new Date().getFullYear()}`, '') +
		', ' +
		date.toLocaleTimeString('en').toLowerCase()
	);
}
