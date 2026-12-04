import { expect, test } from '@playwright/test';

// Fixed seed keeps the dealt hand, lighting phase and screenshots reproducible.
// The same seed is accepted by the UI as `?seed=<64 hex chars>`.
const FIXED_SEED = '0'.repeat(63) + '1';

test.describe('phase-1 table vertical slice', () => {
  test('loads bundled packages, creates a profile, binds and starts a match', async ({ page }) => {
    await page.goto(`/?seed=${FIXED_SEED}`);

    await expect(page.getByRole('heading', { name: '参数化策略（本期）' })).toBeVisible();
    await expect(
      page.locator('.package-list').getByText('builtin.pig.mvp-bias', { exact: true }),
    ).toBeVisible();
    await expect(
      page.locator('.package-list').getByText('user.pig.cautious', { exact: true }),
    ).toBeVisible();
    await expect(page.getByText('PARAMETER_ADAPTER')).toBeVisible();

    await page.getByLabel('Profile ID').fill('e2e-profile');
    await page.getByRole('button', { name: '创建新 revision' }).click();
    await expect(page.getByText(/已创建 e2e-profile@1/)).toBeVisible();

    await page.getByLabel('绑定 Profile').selectOption('e2e-profile@1');
    await page.getByRole('button', { name: '绑定为下局 AI 策略' }).click();
    await expect(page.locator('.binding-chip')).toContainText('builtin.pig.mvp-bias@1.0.0');
    await expect(page.locator('.binding-facts')).toContainText('PARAMETER_ADAPTER');

    await expect(page).toHaveScreenshot('strategy-panel.png', {
      fullPage: true,
      animations: 'disabled',
    });

    await page.locator('.welcome-panel').getByRole('button', { name: '新建对局' }).click();
    await expect(page.locator('.card-table')).toBeVisible();
    await expect(page.getByText('第 1 / 5 局')).toBeVisible();
    await expect(page.getByText('亮牌阶段')).toBeVisible();
    await expect(page.getByText('推荐', { exact: true })).toBeVisible();

    await expect(page).toHaveScreenshot('table-lighting.png', {
      fullPage: true,
      animations: 'disabled',
    });
  });

  test('submits lighting and reaches the playing phase with a fixed seed', async ({ page }) => {
    await page.goto(`/?seed=${FIXED_SEED}`);
    await page.locator('.welcome-panel').getByRole('button', { name: '新建对局' }).click();
    await expect(page.getByText('亮牌阶段')).toBeVisible();
    await page.getByRole('button', { name: '不亮' }).click();
    await expect(page.getByText('出牌阶段')).toBeVisible();
    // Wait until the AI turn loop settles on the human decision point; this
    // avoids capturing a transient trick while background plays are running.
    await expect(page.getByText(/轮到你出牌/)).toBeVisible();
    // A pending trick-display timer can still advance the table after the turn
    // label appears, so let the display settle before comparing screenshots.
    await page.waitForTimeout(1_500);
    await expect(page).toHaveScreenshot('table-playing.png', {
      fullPage: true,
      animations: 'disabled',
      timeout: 10_000,
    });
  });

  test('keeps the strategy panel usable on a narrow viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: '参数化策略（本期）' })).toBeVisible();
    await expect(
      page.locator('.package-list').getByText('builtin.pig.mvp-bias', { exact: true }),
    ).toBeVisible();
    await expect(page).toHaveScreenshot('strategy-panel-mobile.png', {
      fullPage: true,
      animations: 'disabled',
    });
  });
});
