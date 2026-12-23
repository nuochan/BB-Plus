import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier.startsWith('.') && !specifier.endsWith('.ts') && !specifier.endsWith('.js')) {
			return nextResolve(`${specifier}.ts`, context);
		}
		return nextResolve(specifier, context);
	},
});

const {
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
} = await import('../src/i18n/core.ts');

const ROOT = resolve(import.meta.dirname, '..');

function placeholders(template: string): string[] {
	return [...new Set([...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(m => m[1]))].sort();
}

test('en and zh-Hans catalogues have identical keys and non-empty strings', () => {
	const enKeys = Object.keys(en).sort();
	const zhKeys = Object.keys(zhHans).sort();
	assert.deepEqual(zhKeys, enKeys);

	for (const locale of ['en', 'zh-Hans'] as const) {
		for (const [key, value] of Object.entries(catalogs[locale])) {
			assert.equal(typeof value, 'string', `${locale}.${key} must be a string`);
			assert.ok(value.trim().length > 0, `${locale}.${key} must not be blank`);
		}
	}
});

test('every zh-Hans entry preserves the exact placeholder set of its en counterpart', () => {
	for (const key of Object.keys(en) as (keyof typeof en)[]) {
		assert.deepEqual(
			placeholders(zhHans[key]),
			placeholders(en[key]),
			`placeholder mismatch for key "${key}"`,
		);
	}
});

test('all pageTitle keys retain the BB-Plus prefix across locales', () => {
	for (const key of Object.keys(en) as (keyof typeof en)[]) {
		if (!key.startsWith('pageTitle.')) continue;
		assert.ok(en[key].startsWith('BB-Plus'), `en.${key} must start with BB-Plus`);
		assert.ok(zhHans[key].startsWith('BB-Plus'), `zh-Hans.${key} must start with BB-Plus`);
	}
});

test('every data-i18n* attribute in extension HTML pages maps to a known catalogue key', () => {
	const htmlFiles = [
		'src/popup/index.html',
		'src/pages/consent/index.html',
		'src/pages/queue/index.html',
		'src/pages/history/index.html',
		'src/pages/safelist/index.html',
		'src/pages/import/index.html',
		'src/pages/integrations/index.html',
	];
	const attrRegex = /data-i18n(?:-[a-z-]+)?="([^"]+)"/g;

	for (const relPath of htmlFiles) {
		const html = readFileSync(resolve(ROOT, relPath), 'utf8');
		const matches = [...html.matchAll(attrRegex)];
		assert.ok(matches.length > 0, `${relPath} must contain data-i18n attributes`);
		for (const match of matches) {
			const key = match[1];
			assert.ok(key in en, `${relPath} references unknown i18n key "${key}"`);
		}
	}
});

test('resolveLocale honours explicit overrides and auto-detects Simplified Chinese safely', () => {
	assert.equal(normalizeLanguagePreference('auto'), 'auto');
	assert.equal(normalizeLanguagePreference('en'), 'en');
	assert.equal(normalizeLanguagePreference('zh-Hans'), 'zh-Hans');
	assert.equal(normalizeLanguagePreference('zh-CN'), DefaultLanguage);
	assert.equal(normalizeLanguagePreference(null), DefaultLanguage);

	assert.equal(resolveLocale('en', ['zh-CN']), 'en');
	assert.equal(resolveLocale('zh-Hans', ['en-US']), 'zh-Hans');

	for (const tag of ['zh-CN', 'zh_CN', 'zh-SG', 'zh-Hans', 'zh-Hans-CN', 'zh-Hans-SG']) {
		assert.equal(resolveLocale('auto', [tag]), 'zh-Hans', `expected ${tag} -> zh-Hans`);
	}

	for (const tag of ['en', 'en-US', 'en-CA', 'zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-TW', 'zh', 'fr-FR', '']) {
		assert.equal(resolveLocale('auto', [tag]), 'en', `expected ${tag} -> en`);
	}

	assert.equal(resolveLocale('auto', ['en-US', 'zh-CN']), 'en');
	assert.equal(resolveLocale('auto', ['fr-FR', 'zh-CN']), 'zh-Hans');
	assert.equal(resolveLocale('auto', ['zh-TW', 'zh-CN']), 'en');
	assert.equal(resolveLocale('auto', []), 'en');
});

test('formatMessage performs single-pass substitution without double-interpolating user input', () => {
	assert.equal(
		formatMessage('muted {name} ({account})', { name: '{account}', account: '@alice' }),
		'muted {account} (@alice)',
	);
	assert.equal(
		t('zh-Hans', 'safelist.status.imported', { count: '1,234' }),
		'已将 1,234 个账号导入白名单。',
	);
	assert.equal(formatMessage('keep {unknown} intact', { other: 'x' }), 'keep {unknown} intact');
});

test('formatReason translates numeric reason codes at render time and preserves external reasons', () => {
	for (let code = 0; code <= 8; code++) {
		const enLabel = formatReason('en', code);
		const zhLabel = formatReason('zh-Hans', code);
		assert.notEqual(enLabel, en['reason.unavailable']);
		assert.notEqual(zhLabel, zhHans['reason.unavailable']);
		assert.notEqual(enLabel, zhLabel);
	}

	assert.equal(formatReason('zh-Hans', -1, 'MXGA: spam'), 'MXGA: spam');
	assert.equal(formatReason('zh-Hans', -1, '   '), zhHans['reason.externalRequest']);
	assert.equal(formatReason('en', 999), en['reason.unavailable']);
	assert.equal(formatHistorySummaryReason('zh-Hans', -1), zhHans['reason.externalExtension']);
});

test('public/_locales messages.json files are valid and match manifest branding rules', () => {
	const enMessages = JSON.parse(readFileSync(resolve(ROOT, 'public/_locales/en/messages.json'), 'utf8'));
	const zhMessages = JSON.parse(readFileSync(resolve(ROOT, 'public/_locales/zh_CN/messages.json'), 'utf8'));
	assert.deepEqual(Object.keys(zhMessages).sort(), Object.keys(enMessages).sort());
	assert.ok(enMessages.extensionDescription?.message?.trim().length > 0);
	assert.ok(zhMessages.extensionDescription?.message?.trim().length > 0);

	const manifestSource = readFileSync(resolve(ROOT, 'src/manifest.ts'), 'utf8');
	assert.ok(manifestSource.includes("name: 'BB-Plus'"));
	assert.ok(manifestSource.includes("short_name: 'BB-Plus'"));
	assert.ok(manifestSource.includes("default_title: 'BB-Plus'"));
	assert.ok(manifestSource.includes("default_locale: 'en'"));
	assert.ok(manifestSource.includes("description: '__MSG_extensionDescription__'"));
});

test('consent disclosure privacy links use the canonical bb-plus.nuochen.dev domain', () => {
	assert.equal(en['consent.policyHref'], 'https://bb-plus.nuochen.dev/privacy');
	assert.equal(en['consent.policyLinkText'], 'bb-plus.nuochen.dev/privacy');
	assert.equal(zhHans['consent.policyHref'], 'https://bb-plus.nuochen.dev/zh-Hans/privacy');
	assert.equal(zhHans['consent.policyLinkText'], 'bb-plus.nuochen.dev/zh-Hans/privacy');

	const consentHtml = readFileSync(resolve(ROOT, 'src/pages/consent/index.html'), 'utf8');
	const policyAnchor = consentHtml.match(
		/<a\s+[^>]*href="([^"]+)"[^>]*data-i18n-href="consent\.policyHref"[^>]*>([^<]+)<\/a>/,
	);
	assert.ok(policyAnchor, 'consent HTML must include the fallback privacy policy anchor');
	const fallbackUrl = new URL(policyAnchor[1]);
	assert.equal(fallbackUrl.origin, 'https://bb-plus.nuochen.dev');
	assert.equal(fallbackUrl.pathname, '/privacy');
	assert.equal(policyAnchor[2], 'bb-plus.nuochen.dev/privacy');
});

test('formatHistoryTimestamp pins English time formatting to the en locale', () => {
	const sample = new Date('2026-12-22T15:04:05Z');
	const seenLocales: unknown[] = [];
	const origTime = sample.toLocaleTimeString.bind(sample);
	sample.toLocaleTimeString = ((locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) => {
		seenLocales.push(locales);
		return origTime(locales, options);
	}) as typeof sample.toLocaleTimeString;

	const enFormatted = formatHistoryTimestamp(sample, 'en');
	assert.deepEqual(seenLocales, ['en']);
	assert.ok(enFormatted.endsWith(origTime('en').toLowerCase()));
	assert.doesNotMatch(enFormatted, /[\u4e00-\u9fff]/);

	seenLocales.length = 0;
	const zhFormatted = formatHistoryTimestamp(sample, 'zh-Hans');
	assert.deepEqual(seenLocales, ['zh-CN']);
	assert.ok(zhFormatted.endsWith(origTime('zh-CN', { hour12: false })));
});
