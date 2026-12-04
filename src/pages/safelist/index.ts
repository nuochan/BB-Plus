import { commafy, exportSafelist, clearSafelist, showSafelistStatus, updateSafelist } from '../../utilities.js';
import { parseSafelist } from '../../models/import_lists.js';
import '../style.css';
import './style.css';

async function importSafelist(input: HTMLInputElement) {
	const file = input.files?.[0];
	if (!file) return;
	input.disabled = true;
	input.value = '';
	showSafelistStatus('Reading safelist…');
	try {
		const entries = parseSafelist(await file.text(), file.name);
		if (entries.length === 0) {
			showSafelistStatus('The file contains no accounts.');
			return;
		}
		await updateSafelist({ kind: 'manual-add', entries });
		showSafelistStatus(`Imported ${commafy(entries.length)} accounts into the safelist.`);
	} catch (error) {
		showSafelistStatus(`Safelist import failed. ${(error as Error).message}`);
	} finally {
		input.disabled = false;
	}
}

document.addEventListener('DOMContentLoaded', () => {
	const input = document.getElementById('import-safelist') as HTMLInputElement;
	input.addEventListener('input', () => void importSafelist(input));
	document.getElementsByName('export-safelist').forEach(e => e.addEventListener('click', exportSafelist));
	document.getElementsByName('clear-safelist').forEach(e => e.addEventListener('click', clearSafelist));
});
