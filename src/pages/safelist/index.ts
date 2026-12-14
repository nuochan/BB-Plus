import { commafy, exportSafelist, clearSafelist, showSafelistStatus, updateSafelist } from '../../utilities.js';
import { parseSafelist } from '../../models/import_lists.js';
import {
	applyDocumentI18n,
	DefaultLanguage,
	loadLocale,
	resolveActiveLocale,
	t,
	watchLocale,
} from '../../i18n/index.js';
import type { SupportedLocale } from '../../i18n/index.js';
import '../style.css';
import './style.css';

let currentLocale: SupportedLocale = resolveActiveLocale(DefaultLanguage);

function applySafelistLocale(locale: SupportedLocale) {
	currentLocale = locale;
	applyDocumentI18n(document, locale);
	document.title = t(locale, 'pageTitle.safelist');
}

async function importSafelist(input: HTMLInputElement) {
	const file = input.files?.[0];
	if (!file) return;
	input.disabled = true;
	input.value = '';
	showSafelistStatus(t(currentLocale, 'safelist.status.reading'));
	try {
		const entries = parseSafelist(await file.text(), file.name);
		if (entries.length === 0) {
			showSafelistStatus(t(currentLocale, 'safelist.status.empty'));
			return;
		}
		await updateSafelist({ kind: 'manual-add', entries });
		showSafelistStatus(t(currentLocale, 'safelist.status.imported', { count: commafy(entries.length) }));
	} catch (error) {
		showSafelistStatus(t(currentLocale, 'safelist.status.importFailed', { message: (error as Error).message }));
	} finally {
		input.disabled = false;
	}
}

document.addEventListener('DOMContentLoaded', () => {
	applySafelistLocale(currentLocale);
	watchLocale(applySafelistLocale);
	void loadLocale().then(({ locale }) => applySafelistLocale(locale)).catch(() => undefined);

	const input = document.getElementById('import-safelist') as HTMLInputElement;
	input.addEventListener('input', () => void importSafelist(input));
	document.getElementsByName('export-safelist').forEach(e => e.addEventListener('click', exportSafelist));
	document.getElementsByName('clear-safelist').forEach(e => e.addEventListener('click', clearSafelist));
});
