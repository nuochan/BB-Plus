import { logstr } from '../constants';
import { resolveActiveLocale, t } from '../i18n/index';
import { MakeToast, RemoveUserBlockHistory, updateSafelist } from '../utilities';
import { UnblockCache } from '../shared';

export function HandleUnblock(action: HistoryAction, body: any, config: Config) {
	const locale = resolveActiveLocale(config.language);
	if (body?.id_str === undefined || body?.screen_name === undefined) {
		console.error(logstr, 'got and unknown or mangled response from an unblock request:', body);
		MakeToast(t(locale, 'toast.unblockParseFailed'), config);
		return;
	}

	const user_id = String(body.id_str);
	RemoveUserBlockHistory(user_id, action).catch(console.error);
	if (UnblockCache.has(user_id)) {
		return;
	}

	UnblockCache.add(user_id);
	void updateSafelist({ kind: 'manual-add', entries: [[user_id, body.screen_name]] })
		.then(() =>
			MakeToast(t(locale, 'toast.nativeUnblockSafelisted', { screenName: body.screen_name }), config),
		)
		.catch(() => {
			UnblockCache.delete(user_id);
			MakeToast(t(locale, 'toast.safelistSaveFailed'), config, { warn: true });
		});
}
