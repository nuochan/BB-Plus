import { defineManifest } from '@crxjs/vite-plugin';

export default defineManifest({
	name: 'BB-Plus',
	short_name: 'BB-Plus',
	description: 'Mutes or blocks paid blue-check accounts on X. Local-only, reversible, open source.',
	version: '0.5.3',
	homepage_url: 'https://github.com/nuochan/BB-Plus',
	manifest_version: 3,
	incognito: 'not_allowed',
	icons: {
		'16': 'icon/icon-16.png',
		'32': 'icon/icon-32.png',
		'48': 'icon/icon-48.png',
		'128': 'icon/icon-128.png',
	},
	action: {
		default_title: 'BB-Plus',
		default_popup: 'src/popup/index.html',
		default_icon: {
			'16': 'icon/icon-16.png',
			'32': 'icon/icon-32.png',
			'48': 'icon/icon-48.png',
			'128': 'icon/icon-128.png',
		},
	},
	background: {
		service_worker: 'src/background/index.ts',
		type: 'module',
	},
	content_scripts: [
		{
			matches: ['*://*.twitter.com/*', '*://twitter.com/*', '*://*.x.com/*', '*://x.com/*'],
			js: ['src/content/index.ts'],
			// Install the fetch/XHR hooks before the first API call of the page.
			run_at: 'document_start',
		},
	],
	permissions: ['storage', 'unlimitedStorage', 'alarms'],
	web_accessible_resources: [
		{
			resources: [
				// only files that are accessed from web pages need to be listed here. ie: injected files and assets
				'src/injected/*',
				'icon/*',
				'pages/consent/*',
			],
			matches: ['*://*.twitter.com/*', '*://twitter.com/*', '*://*.x.com/*', '*://x.com/*'],
		},
	],
});
