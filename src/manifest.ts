import { defineManifest } from '@crxjs/vite-plugin';

export default defineManifest({
	name: 'Blue Blocker Plus',
	description: 'Blocks paid Twitter Blue accounts on x.com and twitter.com',
	version: '0.1.0',
	manifest_version: 3,
	icons: {
		'128': 'icon/icon-128.png',
	},
	action: {
		default_popup: 'src/popup/index.html',
		default_icon: 'icon/icon-128.png',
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
	permissions: ['storage', 'unlimitedStorage'],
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
