import { api, DefaultOptions, logstr } from '../constants.js';
import { abbreviate, clearSafelist, commafy, exportSafelist } from '../utilities.js';
import { QueueLength } from '../background/db.js';
import { FixedIntervalSeconds, normalizeActionPacing } from '../models/pacing.js';
import { hasStartupConsent, LocalResetPendingKey, StartupConsentDefaults } from '../models/startup_consent.js';
import {
	applyDocumentI18n,
	DefaultLanguage,
	loadLocale,
	normalizeLanguagePreference,
	resolveActiveLocale,
	t,
	watchLocale,
} from '../i18n/index.js';
import type { SupportedLocale } from '../i18n/index.js';
import './style.css';

let currentLocale: SupportedLocale = resolveActiveLocale(DefaultLanguage);
let consentUnavailable = false;
let uninstallFailed = false;

function formatSeconds(seconds: number | string): string {
	return t(currentLocale, 'popup.appearance.secondsShort', { seconds });
}

function checkHandler(
	target: HTMLInputElement,
	config: Config,
	key: string,
	options: {
		optionName?: string;
		callback?: (t: HTMLInputElement, startup: boolean) => void;
		confirmUncheck?: () => string;
	} = {},
) {
	// @ts-ignore
	const value = config[key];
	const optionName = options.optionName ?? target.id + '-option';

	target.checked = value;
	const ele = [...document.getElementsByName(target.id)] as HTMLInputElement[];
	ele.forEach(label => {
		if (value) {
			label.classList.add('checked');
		} else {
			label.classList.remove('checked');
		}
	});

	(
		options.callback ??
		(() => {
			document
				.getElementsByName(optionName)
				.forEach(e => (e.style.display = value ? '' : 'none'));
		})
	)(target, true);

	const callback =
		options.callback ??
		(() => {
			updateSavedStatus(target.id + '-status');
			document
				.getElementsByName(optionName)
				.forEach(e => (e.style.display = target.checked ? '' : 'none'));
		});

	target.addEventListener('input', e => {
		const target = e.target as HTMLInputElement;

		if (
			!target.checked &&
			options.confirmUncheck &&
			!window.confirm(options.confirmUncheck())
		) {
			// The user backed out: restore the visual state without saving.
			target.checked = true;
			ele.forEach(label => label.classList.add('checked'));
			return;
		}

		api.storage.sync
			.set({
				[key]: target.checked,
			})
			.then(() => console.debug(logstr, 'saved value', target.checked, 'in', `config.${key}`))
			.then(() => callback(target, false))
			.then(() => {
				// update the checkmark last so that it can be used as the saved status indicator as well
				ele.forEach(label => {
					if (target.checked) {
						label.classList.add('checked');
					} else {
						label.classList.remove('checked');
					}
				});
			});
	});
}

function checkHandlerArrayToString(target: HTMLInputElement, config: Config, key: string) {
	// @ts-ignore
	const value: string[] = config[key];
	target.value = value.join(', ');

	let timeout: number | null = null;
	target.addEventListener('input', e => {
		if (timeout) {
			clearTimeout(timeout);
		}
		timeout = setTimeout(() => updateDisallowedWordsInUsernames(e), 1000);
	});
}

function inputMirror(
	name: string,
	value: any,
	onInput: (e: Event) => void,
	onInputEvent: keyof HTMLElementEventMap = 'input',
) {
	const ele = [...document.getElementsByName(name)] as HTMLInputElement[];
	ele.forEach(input => {
		input.value = value;
		input.addEventListener(onInputEvent, onInput);
		input.addEventListener(onInputEvent === 'input' ? 'change' : 'input', _e => {
			const e = _e.target as HTMLInputElement;
			ele.filter(i => i !== e).forEach(i => (i.value = e.value));
		});
	});
}

function sliderMirror(
	name: string,
	key: 'popupTimer',
	config: Config,
	options: { onInput?: (e: Event, ele: HTMLInputElement[]) => any } = {},
) {
	const ele = [...document.getElementsByName(name)] as HTMLInputElement[];
	ele[0].value = config[key].toString();
	const onInput =
		options?.onInput ??
		((_e: Event) => {
			const target = _e.target as HTMLInputElement;
			ele.forEach(i => (i.value = target.value));
			document
				.getElementsByName(target.name + '-value')
				.forEach(v => (v.textContent = formatSeconds(target.value)));
		});
	onInput({ target: ele[0] } as unknown as Event, ele);
	ele.forEach(input => {
		const value = config[key].toString();
		input.value = value;
		input.addEventListener('input', e =>
			onInput(
				e,
				ele.filter(i => i !== e.target),
			),
		);
		input.addEventListener('change', e => {
			const target = e.target as HTMLInputElement;
			const targetValue = parseInt(target.value, 10);
			if (!Number.isFinite(targetValue)) {
				target.value = config[key].toString();
				return;
			}
			const textValue = formatSeconds(targetValue);
			document
				.getElementsByName(target.name + '-value')
				.forEach(e => (e.innerText = textValue));
			api.storage.sync
				.set({
					[key]: targetValue,
				})
				.then(() =>
					console.debug(logstr, 'saved value', targetValue, 'in', `config.${key}`),
				)
				.then(() => updateSavedStatus(target.name + '-status'));
		});
	});
}

function updateDisallowedWordsInUsernames(changeEvent: Event) {
	const target = changeEvent.target as HTMLInputElement;
	let wordList = target.value.split(',');
	wordList = wordList
		.map(word =>
			// trim white space
			word
				.trim()
				//remove double spaces
				.replace(/ {2,}/g, ' '),
		)
		.filter(w => w);
	api.storage.sync
		.set({ disallowedWords: wordList })
		.then(() => console.debug(logstr, 'saved value', wordList, 'in config.disallowedWords'))
		.then(() => updateSavedStatus('blockstrings-status'));
}

function updateSavedStatus(name: string, savedText?: string) {
	const label = savedText ?? t(currentLocale, 'common.saved');
	// Update status to let user know options were saved.
	document.getElementsByName(name).forEach(status => {
		status.textContent = label;
		setTimeout(() => (status.textContent = null), 1000);
	});
}

function refreshPopupTimerDisplay() {
	const sliders = [...document.getElementsByName('popup-timer')] as HTMLInputElement[];
	if (!sliders.length || !sliders[0].value) return;
	const textValue = formatSeconds(sliders[0].value);
	document.getElementsByName('popup-timer-value').forEach(e => (e.textContent = textValue));
}

function applyPopupLocale(locale: SupportedLocale) {
	currentLocale = locale;
	applyDocumentI18n(document, locale);
	document.title = t(locale, 'pageTitle.popup');
	if (consentUnavailable) {
		const heading = document.getElementById('consent-required-heading');
		const message = document.getElementById('consent-required-message');
		if (heading) heading.textContent = t(locale, 'popup.consent.unavailableHeading');
		if (message) message.textContent = t(locale, 'popup.consent.unavailableMessage');
	}
	if (uninstallFailed) {
		const status = document.getElementById('uninstall-status');
		if (status) status.textContent = t(locale, 'popup.consent.stillInstalled');
	}
	refreshPopupTimerDisplay();
}

function configureActionPacing(value: Config['actionPacing']) {
	const form = document.getElementById('action-pacing-settings') as HTMLFormElement;
	const controls = form.querySelector('fieldset')!;
	const mode = document.getElementById('action-pacing-mode') as HTMLSelectElement;
	const fixed = document.getElementById('action-pacing-fixed')!;
	const interval = document.getElementById('action-pacing-interval') as HTMLInputElement;
	const status = document.getElementById('action-pacing-status')!;
	let saved = normalizeActionPacing(value);

	interval.min = String(FixedIntervalSeconds.min);
	interval.max = String(FixedIntervalSeconds.max);
	interval.valueAsNumber = saved.intervalSeconds;
	mode.value = saved.mode;
	const updateIntervalVisibility = () => {
		fixed.hidden = mode.value !== 'fixed';
		interval.disabled = fixed.hidden;
	};
	updateIntervalVisibility();
	controls.disabled = false;

	mode.addEventListener('change', () => {
		updateIntervalVisibility();
		status.textContent = '';
	});
	interval.addEventListener('input', () => {
		status.textContent = '';
	});
	form.addEventListener('submit', async event => {
		event.preventDefault();
		if (controls.disabled || !form.reportValidity()) return;

		const actionPacing = normalizeActionPacing({
			mode: mode.value,
			intervalSeconds: mode.value === 'fixed' ? interval.valueAsNumber : saved.intervalSeconds,
		});
		controls.disabled = true;
		try {
			await api.storage.sync.set({ actionPacing });
			saved = actionPacing;
			interval.valueAsNumber = saved.intervalSeconds;
			status.textContent = t(currentLocale, 'common.savedPunctuated');
		} catch (error) {
			console.error(logstr, 'could not save action pacing', error);
			status.textContent = t(currentLocale, 'common.couldNotSave');
		} finally {
			controls.disabled = false;
		}
	});
}

// restore state from storage
document.addEventListener('DOMContentLoaded', async () => {
	api.storage.local.onChanged.addListener(items => {
		const consent = items.startupConsentVersion;
		const reset = items[LocalResetPendingKey];
		if (consent?.newValue !== consent?.oldValue || reset?.newValue !== reset?.oldValue) {
			document.body.classList.remove('settings-ready');
			window.location.reload();
		}
	});

	applyPopupLocale(currentLocale);
	const languageSelect = document.getElementById('language-select') as HTMLSelectElement | null;
	watchLocale((locale, preference) => {
		if (languageSelect) languageSelect.value = preference;
		applyPopupLocale(locale);
	});

	const [startup, localeResult] = await Promise.all([
		api.storage.local
			.get({
				...StartupConsentDefaults,
				[LocalResetPendingKey]: false,
				popupActiveTab: 'general',
			})
			.catch(error => {
				console.error(logstr, 'could not read startup consent', error);
				return null;
			}),
		loadLocale().catch(() => null),
	]);
	if (localeResult) {
		applyPopupLocale(localeResult.locale);
	}
	if (!startup || !hasStartupConsent(startup) || startup[LocalResetPendingKey]) {
		if (!startup) {
			consentUnavailable = true;
			document.getElementById('consent-required-heading')!.textContent = t(
				currentLocale,
				'popup.consent.unavailableHeading',
			);
			document.getElementById('consent-required-message')!.textContent = t(
				currentLocale,
				'popup.consent.unavailableMessage',
			);
		}
		const uninstall = document.querySelector<HTMLButtonElement>('#uninstall')!;
		const status = document.getElementById('uninstall-status')!;
		uninstall.addEventListener('click', async () => {
			uninstall.disabled = true;
			uninstallFailed = false;
			status.textContent = '';
			try {
				if (typeof api.management?.uninstallSelf !== 'function') {
					throw new Error('uninstall unavailable');
				}
				await api.management.uninstallSelf({ showConfirmDialog: true });
			} catch {
				uninstallFailed = true;
				status.textContent = t(currentLocale, 'popup.consent.stillInstalled');
			} finally {
				uninstall.disabled = false;
			}
		});
		document.getElementById('consent-required')!.hidden = false;
		return;
	}

	const version = document.getElementById('version') as HTMLElement;
	version.textContent = `v${api.runtime.getManifest().version}`;

	const tabs: {
		[k: string]: { button: HTMLAnchorElement; content: HTMLDivElement; scroll: boolean };
	} = {};

	let popupActiveTab: string;

	function selectTab(tab: string) {
		if (tab === popupActiveTab) {
			return;
		}

		if (!tabs.hasOwnProperty(tab)) {
			if (tab != 'quick' && tab != 'advanced') {
				throw new Error(
					'invalid tab value. must be one of: ' +
						Object.values(tabs)
							.map(x => `'${x}'`)
							.join(', ') +
						'.',
				);
			}
			// Gracefully migrate users to new tabs
			tab = 'general';
		}

		tabs[tab].content.style.display = 'block';
		tabs[tab].button.style.flexGrow = '1000';

		const tabButtonBorder = tabs[tab].button.getElementsByTagName('div')[0] as HTMLElement;
		tabButtonBorder.style.borderBottomWidth = '5px';

		if (tabs[tab].scroll) {
			document.body.style.overflowY = '';
		} else {
			document.body.style.overflowY = 'hidden';
		}

		if (popupActiveTab) {
			tabs[popupActiveTab].content.style.display = 'none';
			tabs[popupActiveTab].button.style.flexGrow = '';

			const tabButtonBorder = tabs[popupActiveTab].button.getElementsByTagName(
				'div',
			)[0] as HTMLElement;
			tabButtonBorder.style.borderBottomWidth = '0';
		}

		popupActiveTab = tab;
		api.storage.local.set({
			popupActiveTab,
		});
	}

	function registerTab(tab: string, options: { buttonId?: string; scroll?: boolean } = {}) {
		const button = document.getElementById(
			options.buttonId ?? 'button-' + tab,
		) as HTMLAnchorElement;

		const content = document.getElementById(tab) as HTMLDivElement;
		content.style.display = 'none';
		tabs[tab] = {
			button,
			content,
			scroll: options.scroll ?? false,
		};

		button.addEventListener('click', event => {
			event.preventDefault();
			selectTab(tab);
		});
		console.debug(logstr, 'registered tab', tab, tabs[tab]);
	}

	registerTab('general');
	registerTab('verified');
	registerTab('moderation');
	registerTab('appearance');
	registerTab('advanced', { scroll: true });
	selectTab(tabs.hasOwnProperty(startup.popupActiveTab) ? startup.popupActiveTab : 'general');
	document.body.classList.add('settings-ready');

	// checkboxes
	const blockedUsersCount = document.getElementById('blocked-users-count') as HTMLElement;
	const blockedUserQueueLength = document.getElementById(
		'blocked-user-queue-length',
	) as HTMLElement;
	const suspendBlockCollection = document.getElementById(
		'suspend-block-collection',
	) as HTMLInputElement;
	const showBlockPopups = document.getElementById('show-block-popups') as HTMLInputElement;
	const silentMode = document.getElementById('silent-mode') as HTMLInputElement;
	const muteInsteadOfBlock = document.getElementById('mute-instead-of-block') as HTMLInputElement;
	const blockFollowing = document.getElementById('block-following') as HTMLInputElement;
	const blockFollowers = document.getElementById('block-followers') as HTMLInputElement;
	const skipFollowingQrts = document.getElementById('skip-following-qrts') as HTMLInputElement;
	const skipVerified = document.getElementById('skip-verified') as HTMLInputElement;
	const skipAffiliated = document.getElementById('skip-affiliated') as HTMLInputElement;
	const skipGovernment = document.getElementById('skip-government') as HTMLInputElement;
	const skip1Mplus = document.getElementById('skip-1mplus') as HTMLInputElement;
	const blockPromoted = document.getElementById('block-promoted-tweets') as HTMLInputElement;
	const blockForUse = document.getElementById('block-for-use') as HTMLInputElement;
	const blockForGrok = document.getElementById('block-for-grok') as HTMLInputElement;
	const skipCheckmark = document.getElementById('skip-checkmark') as HTMLInputElement;
	const disallowedWordsCheckmark = document.getElementById('blockstrings') as HTMLInputElement;
	const disallowedWordsInput = document.getElementById('blockstrings-input') as HTMLInputElement;

	api.storage.sync.get(DefaultOptions).then(_config => {
		const config = _config as Config;
		const languagePreference = normalizeLanguagePreference(config.language);
		applyPopupLocale(resolveActiveLocale(languagePreference));
		if (languageSelect) {
			languageSelect.value = languagePreference;
			languageSelect.addEventListener('change', () => {
				const selected = normalizeLanguagePreference(languageSelect.value);
				applyPopupLocale(resolveActiveLocale(selected));
				api.storage.sync
					.set({ language: selected })
					.then(() => console.debug(logstr, 'saved value', selected, 'in config.language'))
					.then(() => updateSavedStatus('language-status'));
			});
		}

		configureActionPacing(config.actionPacing);
		checkHandler(suspendBlockCollection, config, 'suspendedBlockCollection', {
			callback(target: HTMLInputElement, startup: boolean) {
				if (!startup) {
					updateSavedStatus(
						target.id + '-status',
						t(currentLocale, target.checked ? 'common.paused' : 'common.resumed'),
					);
				}
				api.action?.setIcon({
					path: target.checked ? '/icon/icon-128-greyscale.png' : '/icon/icon-128.png',
				});
			},
		});
		checkHandler(showBlockPopups, config, 'showBlockPopups');
		checkHandler(silentMode, config, 'silentMode');
		checkHandler(muteInsteadOfBlock, config, 'mute');
		checkHandler(blockFollowing, config, 'blockFollowing');
		checkHandler(blockFollowers, config, 'blockFollowers');
		checkHandler(skipFollowingQrts, config, 'skipFollowingQrts');
		checkHandler(skipVerified, config, 'skipVerified');
		checkHandler(skipAffiliated, config, 'skipAffiliated');
		checkHandler(skipGovernment, config, 'skipGovernment', {
			confirmUncheck: () => t(currentLocale, 'popup.verified.skipGovernmentConfirm'),
			callback(target: HTMLInputElement, startup: boolean) {
				if (!startup) {
					updateSavedStatus(target.id + '-status');
				}
				document.getElementsByName('skip-government-warning').forEach(e => {
					e.style.display = target.checked ? 'none' : '';
				});
			},
		});
		checkHandler(skip1Mplus, config, 'skip1Mplus', {
			optionName: 'skip-follower-count-option',
		});
		checkHandler(blockPromoted, config, 'blockPromoted');
		checkHandler(blockForUse, config, 'blockForUse');
		checkHandler(blockForGrok, config, 'blockForGrok');
		checkHandler(skipCheckmark, config, 'skipBlueCheckmark', {
			callback(target: HTMLInputElement, startup: boolean) {
				if (!startup) {
					updateSavedStatus(target.id + '-status');
				}
				document
					.getElementsByName(target.id + '-option')
					.forEach(e => (e.style.display = target.checked ? '' : 'none'));
				document
					.querySelectorAll<HTMLElement>('[data-bb-skip-checkmark]')
					.forEach(e => (e.style.display = target.checked ? 'none' : ''));
			},
		});
		checkHandler(disallowedWordsCheckmark, config, 'blockDisallowedWords');
		checkHandlerArrayToString(disallowedWordsInput, config, 'disallowedWords');

		document
			.getElementsByName('skip-follower-count-value')
			.forEach(e => (e.innerText = abbreviate(config.skipFollowerCount)));
		inputMirror('skip-follower-count', config.skipFollowerCount, e => {
			const target = e.target as HTMLInputElement;
			const value = parseInt(target.value, 10);
			if (!Number.isFinite(value) || value < 0) {
				// An empty or malformed field used to be stored as NaN, which
				// silently disabled the follower threshold until re-entered.
				updateSavedStatus(target.name + '-status', t(currentLocale, 'common.invalid'));
				return;
			}
			const textValue = abbreviate(value);
			document
				.getElementsByName('skip-follower-count-value')
				.forEach(e => (e.innerText = textValue));
			api.storage.sync
				.set({
					skipFollowerCount: value,
				})
				.then(() =>
					console.debug(logstr, 'saved value', value, 'in config.skipFollowerCount'),
				)
				.then(() => updateSavedStatus(target.name + '-status'));
		});

		inputMirror('toasts-location', config.toastsLocation, e => {
			const target = e.target as HTMLInputElement;
			api.storage.sync
				.set({
					toastsLocation: target.value,
				})
				.then(() =>
					console.debug(logstr, 'saved value', target.value, 'in config.toastsLocation'),
				)
				.then(() => updateSavedStatus(target.name + '-status'));
		});

		sliderMirror('popup-timer', 'popupTimer', config);

		// safelist logic
		// import cannot be done here, only on a standalone page
		document
			.getElementsByName('export-safelist')
			.forEach(e => e.addEventListener('click', exportSafelist));
		document.getElementsByName('clear-safelist').forEach(e => e.addEventListener('click', clearSafelist));
	});

	// set the block value immediately
	api.storage.local.get({ BlockCounter: 0 }).then(items => {
		blockedUsersCount.textContent = commafy(items.BlockCounter);
	});
	api.storage.local.onChanged.addListener(items => {
		const counterChanged = items.hasOwnProperty('BlockCounter');
		if (counterChanged) {
			blockedUsersCount.textContent = commafy(items.BlockCounter.newValue ?? 0);
		}
		if (counterChanged || items.hasOwnProperty('BlockQueue') || items[LocalResetPendingKey]?.oldValue === true) {
			QueueLength().then(count => {
				blockedUserQueueLength.textContent = commafy(count);
			});
		}
	});

	QueueLength().then(count => {
		blockedUserQueueLength.textContent = commafy(count);
	});
});
