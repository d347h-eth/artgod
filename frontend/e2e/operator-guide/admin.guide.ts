import { test, expect, capture } from './guide';
import {
	ADMIN_BOTS_SCENARIO,
	ADMIN_BOTS_SCENARIO_QUERY_PARAM,
	OPERATOR_GUIDE_BID
} from '../../src/lib/e2e/admin-bots-fixtures';

test('review the imported wallet and assign it to the bidding bot', async ({ page }) => {
	await page.setViewportSize({ width: 768, height: 1100 });
	const panel = page.locator('.admin-section-frame');
	const bots = `/e2e-harness/admin/bots?${ADMIN_BOTS_SCENARIO_QUERY_PARAM}=`;
	await page.goto(bots + ADMIN_BOTS_SCENARIO.ImportedWallet);
	await expect(panel.getByRole('button', { name: 'import wallet' })).toBeEnabled();
	const wallet = panel.getByLabel('Configured wallets');
	await expect(wallet.getByText('Bidding', { exact: true })).toBeVisible();
	await expect(wallet.getByText('locked')).toBeVisible();
	await expect(wallet.getByText('unassigned')).toBeVisible();
	await capture(panel, 'wallet');

	await page.goto(bots + ADMIN_BOTS_SCENARIO.AssignWallet);
	const start = panel.getByRole('button', { name: 'start', exact: true });
	await expect(start).toBeDisabled();
	await panel.getByRole('combobox').selectOption({ index: 1 });
	await panel.getByRole('button', { name: 'apply wallet' }).click();
	await expect(panel.getByRole('region', { name: 'Bot state' })).toContainText('Bidding · 0x');
	await expect(
		panel.getByText(`${OPERATOR_GUIDE_BID.ceilingEth} WETH for the OpenSea conduit`)
	).toBeVisible();
	await expect(start).toBeEnabled();
	await page.mouse.move(0, 0);
	await capture(panel, 'start-bot');
});
