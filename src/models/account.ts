import { api } from '../constants';
import { StartupConsentDefaults, hasStartupConsent } from './startup_consent';

// Only the logged-in actor can own a queue. Never infer this from a profile,
// a target in a timeline, a CSRF token or a previous login.
export function actorCookie(cookies: string): string | null {
	const values = cookies.split(';').map(part => part.trim()).filter(part => part.startsWith('twid='));
	if (values.length !== 1) return null;
	try {
		const value = decodeURIComponent(values[0].slice(5));
		return /^u=([1-9]\d{0,24})$/.exec(value.replace(/^"(.*)"$/, '$1'))?.[1] ?? null;
	} catch {
		return null;
	}
}

export interface Binding {
	actor: string;
	key: string;
	session: string;
}

export const accountDefaults = {
	...StartupConsentDefaults,
	activeAccount: null as Binding | null,
	accountStores: {} as Record<string, string>,
};

export async function accountKeys(): Promise<string[]> {
	const { accountStores } = await api.storage.local.get(accountDefaults);
	return Object.values(accountStores);
}

export function authorized(binding: Binding | null, state: typeof accountDefaults, finishing = false): binding is Binding {
	return !!binding && hasStartupConsent(state) && !!binding.key &&
		state.accountStores[binding.actor] === binding.key &&
		(finishing || (state.activeAccount?.session === binding.session &&
			state.activeAccount?.key === binding.key && state.activeAccount?.actor === binding.actor));
}

// A document cannot silently rebind outstanding imports, parser promises or
// delivery callbacks. A new approval gets a fresh session even on A → B → A.
let pinned: Binding | null = null;
export function pin(binding: Binding | null) {
	if (!binding || (pinned && binding.session !== pinned.session)) return false;
	pinned = binding;
	return true;
}
export function documentBinding() {
	return pinned;
}

export async function accountState() {
	return await api.storage.local.get(accountDefaults) as typeof accountDefaults;
}
