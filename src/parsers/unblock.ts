import { logstr } from '../constants';
import { MakeToast, RemoveUserBlockHistory, updateSafelist } from '../utilities';
import { UnblockCache } from '../shared';

export function HandleUnblock(e: CustomEvent<BlueBlockerEvent>, body: any, config: Config) {
	if (body?.id_str === undefined || body?.screen_name === undefined) {
		console.error(logstr, 'got and unknown or mangled response from an unblock request:', body);
		MakeToast("couldn't parse unblock response", config);
		return;
	}

	const user_id = String(body.id_str);
	if (UnblockCache.has(user_id)) {
		return;
	}

	RemoveUserBlockHistory(user_id).catch(console.error); // just log the error in case the user doesn't exist
	UnblockCache.add(user_id);
	void updateSafelist({ kind: 'manual-add', entries: [[user_id, body.screen_name]] })
		.then(() => MakeToast(`okay, @${body.screen_name} won't be blocked again.`, config))
		.catch(() => {
			UnblockCache.delete(user_id);
			MakeToast('Could not save this account to the safelist.', config, { warn: true });
		});
}
