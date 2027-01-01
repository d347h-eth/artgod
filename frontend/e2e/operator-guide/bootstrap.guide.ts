import { BOOTSTRAP_ACTION_LABEL } from '@artgod/shared/bootstrap/operation-output';
import { BOOTSTRAP_ENUMERATION_MODE } from '@artgod/shared/bootstrap/pipeline';
import { BOOTSTRAP_CONTRACT_ADDRESS_SAFETY_ACKNOWLEDGEMENT } from '../../src/lib/bootstrap-contract-probe';
import { TEST_IDS } from '../../src/lib/test-ids';
import {
	BOOTSTRAP_PROBE_E2E_ROUTE_PATH,
	installBootstrapProbeApiMock
} from '../helpers/bootstrap-probe-api';
import { test, expect, capture, milady } from './guide';

test('configure the entire Milady Maker contract without queuing a bootstrap', async ({ page }) => {
	// Use the single-column form so the contract address fits beside the probe control.
	await page.setViewportSize({ width: 1080, height: 1080 });
	const metadata = JSON.stringify({
		name: 'Milady 0',
		image: milady.source(0)
	});
	const api = await installBootstrapProbeApiMock(page, {
		sample: (response) => ({
			...response,
			sample: {
				...response.sample,
				tokenUri: 'https://www.miladymaker.net/milady/json/0',
				tokenUriPayload: metadata,
				tokenUriPayloadBytes: Buffer.byteLength(metadata)
			}
		})
	});
	await page.goto(BOOTSTRAP_PROBE_E2E_ROUTE_PATH);
	const form = page.locator('.bootstrap-create-form');
	await form
		.getByRole('checkbox', { name: BOOTSTRAP_CONTRACT_ADDRESS_SAFETY_ACKNOWLEDGEMENT })
		.check();
	await form.locator('#bootstrap-address').fill(milady.address);
	await form.getByRole('button', { name: BOOTSTRAP_ACTION_LABEL.Probe, exact: true }).click();
	await expect(form.locator('#bootstrap-sample')).toHaveValue('0');
	await form.getByRole('button', { name: 'apply "entire contract"', exact: true }).click();
	await form.getByTitle(`apply "${milady.slug}"`, { exact: true }).click();
	await form.getByTitle('apply "image"', { exact: true }).click();
	await form.getByRole('button', { name: 'resolve #0', exact: true }).click();
	await expect(form.locator('#bootstrap-opensea .bootstrap-resolution-badge')).toHaveText(
		'resolved'
	);
	await expect(form.locator('#bootstrap-opensea-slug')).toHaveValue(milady.slug);
	await expect(form.getByRole('button', { name: 'queue bootstrap', exact: true })).toBeEnabled();

	const preview = form.getByTestId(TEST_IDS.BootstrapProbeTokenCard).getByRole('img');
	await preview.scrollIntoViewIfNeeded();
	await preview.evaluate((image: HTMLImageElement) => image.decode());
	await page.mouse.move(0, 0);
	await expect(form.locator('#bootstrap-scope-mode')).toHaveValue(
		BOOTSTRAP_ENUMERATION_MODE.Enumerable
	);
	await expect(form.getByText(`${milady.count} tokens in total.`, { exact: true })).toBeVisible();
	await expect(form.locator('#bootstrap-range-count')).toBeHidden();
	await capture(form, 'bootstrap');
	expect(api.mutations).toEqual([]);
});
