import { api } from '../constants';
import {
	catalogs,
	DefaultLanguage,
	en,
	formatHistorySummaryReason,
	formatHistoryTimestamp,
	formatMessage,
	formatReason,
	normalizeLanguagePreference,
	resolveLocale,
	t,
	zhHans,
} from './core';
import type { LanguagePreference, MessageKey, SupportedLocale } from './core';

export {
	catalogs,
	DefaultLanguage,
	en,
	formatHistorySummaryReason,
	formatHistoryTimestamp,
	formatMessage,
	formatReason,
	normalizeLanguagePreference,
	resolveLocale,
	t,
	zhHans,
};
export type { LanguagePreference, MessageKey, SupportedLocale };

export function detectBrowserLocales(): string[] {
	const tags: string[] = [];
	try {
		const uiLang = api.i18n?.getUILanguage?.();
		if (uiLang) tags.push(uiLang);
	} catch {
		// Fall back to navigator locales if extension i18n is unavailable.
	}
	if (typeof navigator !== 'undefined') {
		if (Array.isArray(navigator.languages)) {
			tags.push(...navigator.languages);
		}
		if (navigator.language) {
			tags.push(navigator.language);
		}
	}
	return tags;
}

export function resolveActiveLocale(preference: unknown): SupportedLocale {
	return resolveLocale(preference, detectBrowserLocales());
}

export async function loadLocale(): Promise<{
	preference: LanguagePreference;
	locale: SupportedLocale;
}> {
	const items = await api.storage.sync.get({ language: DefaultLanguage });
	const preference = normalizeLanguagePreference(items.language);
	return {
		preference,
		locale: resolveActiveLocale(preference),
	};
}

export function watchLocale(
	onChange: (locale: SupportedLocale, preference: LanguagePreference) => void,
): void {
	api.storage.sync.onChanged.addListener(items => {
		if (!items.hasOwnProperty('language')) return;
		const preference = normalizeLanguagePreference(items.language.newValue);
		onChange(resolveActiveLocale(preference), preference);
	});
}

export function applyDocumentI18n(doc: Document, locale: SupportedLocale): void {
	doc.documentElement.lang = locale;

	doc.querySelectorAll<HTMLElement>('[data-i18n]').forEach(el => {
		const key = el.dataset.i18n as MessageKey | undefined;
		if (key && key in en) {
			el.textContent = t(locale, key);
		}
	});

	doc.querySelectorAll<HTMLElement>('[data-i18n-placeholder]').forEach(el => {
		const key = el.dataset.i18nPlaceholder as MessageKey | undefined;
		if (key && key in en) {
			el.setAttribute('placeholder', t(locale, key));
		}
	});

	doc.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach(el => {
		const key = el.dataset.i18nTitle as MessageKey | undefined;
		if (key && key in en) {
			el.setAttribute('title', t(locale, key));
		}
	});

	doc.querySelectorAll<HTMLElement>('[data-i18n-aria-label]').forEach(el => {
		const key = el.dataset.i18nAriaLabel as MessageKey | undefined;
		if (key && key in en) {
			el.setAttribute('aria-label', t(locale, key));
		}
	});

	doc.querySelectorAll<HTMLAnchorElement>('[data-i18n-href]').forEach(el => {
		const key = el.dataset.i18nHref as MessageKey | undefined;
		if (key && key in en) {
			el.href = t(locale, key);
		}
	});
}

// Safely interpolate text values and DOM nodes into a message template without
// ever invoking innerHTML. Returned strings and nodes can be passed directly to
// Element.prototype.append(...parts).
export function buildTemplateParts(
	template: string,
	textParams: Record<string, string | number>,
	nodeParams: Record<string, Node>,
): Array<string | Node> {
	const parts: Array<string | Node> = [];
	const tokenRegex = /\{([a-zA-Z0-9_]+)\}/g;
	let lastIndex = 0;
	let match: RegExpExecArray | null;
	while ((match = tokenRegex.exec(template)) !== null) {
		if (match.index > lastIndex) {
			parts.push(template.slice(lastIndex, match.index));
		}
		const name = match[1];
		if (Object.prototype.hasOwnProperty.call(nodeParams, name)) {
			parts.push(nodeParams[name]);
		} else if (Object.prototype.hasOwnProperty.call(textParams, name)) {
			parts.push(String(textParams[name]));
		} else {
			parts.push(match[0]);
		}
		lastIndex = tokenRegex.lastIndex;
	}
	if (lastIndex < template.length) {
		parts.push(template.slice(lastIndex));
	}
	return parts;
}
