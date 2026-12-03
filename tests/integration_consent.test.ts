import test from 'node:test';
import assert from 'node:assert/strict';

import {
	IntegrationWarningVersion,
	integrationAccount,
	isCurrentIntegrationConsent,
	makeIntegrationConsent,
} from '../src/models/integration_consent.ts';

test('integration lookup shares the ID and the handle needed by compatible peers', () => {
	assert.deepEqual(integrationAccount('12345', 'sample_user'), {
		rest_id: '12345', legacy: { screen_name: 'sample_user' },
	});
});

test('a fresh consent is current', () => {
	const consent = makeIntegrationConsent(1234567890);
	assert.equal(consent.version, IntegrationWarningVersion);
	assert.equal(consent.acceptedAt, 1234567890);
	assert.equal(isCurrentIntegrationConsent(consent), true);
});

test('missing, malformed, and older consent is rejected', () => {
	assert.equal(isCurrentIntegrationConsent(null), false);
	assert.equal(isCurrentIntegrationConsent(undefined), false);
	assert.equal(isCurrentIntegrationConsent({}), false);
	assert.equal(isCurrentIntegrationConsent({ version: 0, acceptedAt: 1 }), false);
	assert.equal(
		isCurrentIntegrationConsent({ version: IntegrationWarningVersion, acceptedAt: 'now' }),
		false,
	);
	assert.equal(
		isCurrentIntegrationConsent({ version: IntegrationWarningVersion, acceptedAt: NaN }),
		false,
	);
});

test('bumping the warning version invalidates prior consent', () => {
	assert.equal(
		isCurrentIntegrationConsent({
			version: IntegrationWarningVersion - 1,
			acceptedAt: 1234567890,
		}),
		false,
	);
});
