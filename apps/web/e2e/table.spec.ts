import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Fixed seed keeps the dealt hand, lighting phase and screenshots reproducible.
// The same seed is accepted by the UI as `?seed=<64 hex chars>`.
const FIXED_SEED = '0'.repeat(63) + '1';
const TRIAL_FIXTURE = fileURLToPath(new URL('./fixtures/trial-match.json', import.meta.url));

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
    await expect(page.getByText('PARAMETER_ADAPTER', { exact: true })).toBeVisible();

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

  test('preselects recommended lights and explains the recommended play card', async ({ page }) => {
    // Seed 0x23 recommends lighting the sheep and reaches a stable human turn.
    const seed = '0'.repeat(62) + '23';
    await page.goto(`/?seed=${seed}`);
    await page.locator('.welcome-panel').getByRole('button', { name: '新建对局' }).click();

    await expect(page.getByText('亮牌阶段')).toBeVisible();
    const selectedLight = page.locator('.hand.pos-S .card-slot.light-selected');
    await expect(selectedLight).toHaveCount(1);
    await expect(selectedLight).toHaveAttribute('title', /羊/);
    await expect(selectedLight.locator('.card-flag')).toHaveText('亮');
    await expect(page.getByRole('button', { name: '提交亮牌' })).toBeVisible();
    await expect(page.locator('.lighting-skip')).toBeVisible();

    await page.getByRole('button', { name: '提交亮牌' }).click();
    await expect(page.getByText('出牌阶段')).toBeVisible();
    await expect(page.getByText(/轮到你出牌/)).toBeVisible();
    await page.waitForTimeout(1_500);

    const recommended = page
      .locator('.hand.pos-S .card-slot:has(.turn-arrow.variant-card)')
      .first();
    await expect(recommended).toBeVisible();
    await recommended.hover({ position: { x: 24, y: 20 } });

    const tip = page.locator('.recommendation-tip');
    await expect(tip).toBeVisible();
    await expect(tip).toContainText('AI 推荐');
    await expect(tip.locator('.recommendation-tip-headline')).not.toBeEmpty();
    // 详细视角已移到「动态分析」弹窗，牌桌气泡只保留卡牌与一句结论。
    await expect(page.getByRole('button', { name: '动态分析' })).toBeVisible();
  });

  test('edits a profile into a new revision and deletes only that revision', async ({ page }) => {
    await page.goto(`/?seed=${FIXED_SEED}`);
    await page.getByLabel('Profile ID').fill('e2e-edit');
    await page.getByRole('button', { name: '创建新 revision' }).click();
    await expect(page.getByText(/已创建 e2e-edit@1/)).toBeVisible();

    await page.getByRole('button', { name: '编辑参数' }).click();
    await expect(page.getByText(/正在编辑 e2e-edit@1/)).toBeVisible();
    await page.getByRole('slider', { name: /保留关键牌/ }).fill('4');
    await page.getByRole('button', { name: '保存为新 revision' }).click();
    await expect(page.getByText(/已保存 e2e-edit@2/)).toBeVisible();
    await expect(page.locator('.profile-audit .profile-audit-head')).toContainText('e2e-edit@2');

    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: '删除此 revision' }).click();
    await expect(page.getByText(/已删除 Profile e2e-edit@2/)).toBeVisible();

    await page.getByLabel('绑定 Profile').selectOption('e2e-edit@1');
    await expect(page.locator('.profile-audit .profile-audit-head')).toContainText('e2e-edit@1');
  });

  test('four-AI mode defaults to open south and can toggle every seat hand', async ({ page }) => {
    await page.goto(`/?seed=${FIXED_SEED}`);
    await page.locator('.match-start select').selectOption('FOUR_AI');
    await page.locator('.welcome-panel').getByRole('button', { name: '新建对局' }).click();

    const table = page.locator('.card-table.is-four-ai');
    await expect(table).toBeVisible();

    for (const [seat, seatClass] of [
      ['N', 'north'],
      ['W', 'west'],
      ['E', 'east'],
    ] as const) {
      const hand = page.locator(`.hand.pos-${seat}`);
      // Only south starts open; the other three seats start with card backs.
      await expect(hand.locator('.back-slot').first()).toBeVisible();
      await expect(
        page.locator(`.seat-${seatClass} .seat-reveal-toggle`),
      ).toHaveText('开牌');
    }

    const south = page.locator('.hand.pos-S');
    await expect(south.locator('.card-slot').first()).toBeVisible();
    const southToggle = page.locator('.south-plate .seat-reveal-toggle');
    await expect(southToggle).toHaveText('闭牌');

    // Four-AI play is fully automatic: no human turn hints after the seat plate.
    await expect(page.locator('.south-meta-center .turn-hint')).toHaveCount(0);
    await expect(page.locator('.south-meta-center .muted-light')).toHaveCount(0);

    const north = page.locator('.hand.pos-N');
    const northToggle = page.locator('.seat-north .seat-reveal-toggle');
    await northToggle.click();
    await expect(north.locator('.card-slot').first()).toBeVisible();
    await expect(northToggle).toHaveText('闭牌');
    await northToggle.click();
    await expect(north.locator('.card-slot')).toHaveCount(0);
    await expect(north.locator('.back-slot').first()).toBeVisible();
    await expect(northToggle).toHaveText('开牌');

    const autoContinueSwitch = page
      .locator('.header-actions .pilot-switch')
      .filter({ hasText: '自动续开' });
    const autoContinue = autoContinueSwitch.locator('input');
    await expect(autoContinue).toBeChecked();
    await expect(autoContinue).toBeEnabled();
    await autoContinueSwitch.click();
    await expect(autoContinue).not.toBeChecked();
  });

  test('returns to the setup page from the brand title at any time', async ({ page }) => {
    await page.goto(`/?seed=${FIXED_SEED}`);
    const home = page.getByRole('button', { name: '拱猪游戏' });
    await expect(home).toBeVisible();

    // Clicking on the setup page keeps the setup page visible.
    await home.click();
    await expect(page.locator('.welcome-panel')).toBeVisible();

    await page.locator('.welcome-panel').getByRole('button', { name: '新建对局' }).click();
    await expect(page.locator('.card-table')).toBeVisible();

    // Clicking during a match abandons the table and returns to the setup page.
    await home.click();
    await expect(page.locator('.welcome-panel')).toBeVisible();
    await expect(page.locator('.card-table')).toHaveCount(0);
  });

  test('imports a whole match from the table menu and starts from any deal', async ({ page }) => {
    await page.goto(`/?seed=${FIXED_SEED}`);
    await page.locator('.welcome-panel').getByRole('button', { name: '新建对局' }).click();
    await expect(page.locator('.card-table')).toBeVisible();

    // The primary action is a dropdown; default item still starts a new match.
    const trigger = page.locator('.match-menu-trigger');
    await expect(trigger).toContainText('新建对局');
    await trigger.click();
    await expect(page.getByRole('menuitem', { name: '新建对局' })).toBeVisible();

    const chooserPromise = page.waitForEvent('filechooser');
    await page.getByRole('menuitem', { name: '导入牌局' }).click();
    const chooser = await chooserPromise;
    await chooser.setFiles(TRIAL_FIXTURE);

    const dialog = page.getByRole('dialog', { name: '选择起始牌副' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('整盘牌局')).toBeVisible();
    await expect(dialog.getByText('第 1 局 · 第 2 副')).toBeVisible();
    await expect(dialog.getByText(/副前总分 A -200 ·\s*B -100/)).toBeVisible();

    page.once('dialog', (confirm) => confirm.accept());
    await dialog
      .locator('.trial-deal-row')
      .filter({ hasText: '第 1 局 · 第 2 副' })
      .getByRole('button', { name: '从这副开始' })
      .click();

    await expect(page.locator('.card-table')).toBeVisible();
    await expect(page.locator('.header-match-number')).toHaveText('试打');
    await expect(page.locator('.header-match-info')).toContainText('第 1 局');
    await expect(page.locator('.header-match-info')).toContainText('第 2 副');
    // The imported pre-deal total, not a continuation of the abandoned match.
    await expect(page.locator('.score-board-current .score-value').nth(0)).toHaveText('-200');
    await expect(page.locator('.score-board-current .score-value').nth(1)).toHaveText('-100');
  });

  test('imports a single deal and starts it immediately', async ({ page }) => {
    await page.goto(`/?seed=${FIXED_SEED}`);
    const fixture = JSON.parse(readFileSync(TRIAL_FIXTURE, 'utf8')) as {
      deals: unknown[];
      [key: string]: unknown;
    };
    const singleDeal = Buffer.from(
      JSON.stringify({
        ...fixture,
        scope: 'deal',
        deals: fixture.deals.slice(0, 1),
      }),
    );

    const chooserPromise = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '导入牌局试打' }).click();
    const chooser = await chooserPromise;
    await chooser.setFiles({
      name: 'trial-deal.json',
      mimeType: 'application/json',
      buffer: singleDeal,
    });

    await expect(page.locator('.card-table')).toBeVisible();
    await expect(page.locator('.header-match-number')).toHaveText('试打');
    await expect(page.locator('.header-match-info')).toContainText('第 1 副');
    await expect(page.locator('.trial-import-dialog')).toHaveCount(0);
  });

  test('replays an imported deal and restarts it for manual play', async ({ page }) => {
    await page.goto(`/?seed=${FIXED_SEED}`);
    const fixture = JSON.parse(readFileSync(TRIAL_FIXTURE, 'utf8')) as {
      deals: unknown[];
      [key: string]: unknown;
    };
    const singleDeal = Buffer.from(
      JSON.stringify({
        ...fixture,
        scope: 'deal',
        deals: fixture.deals.slice(0, 1),
      }),
    );

    const chooserPromise = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '导入牌局试打' }).click();
    const chooser = await chooserPromise;
    await chooser.setFiles({
      name: 'trial-replay.json',
      mimeType: 'application/json',
      buffer: singleDeal,
    });

    await expect(page.locator('.header-match-number')).toHaveText('试打');
    const playButton = page.getByRole('button', { name: '播放回放' });
    await expect(playButton).toBeVisible();
    await playButton.click();
    await expect(page.getByRole('button', { name: '暂停回放' })).toBeVisible();

    // Replay runs the imported 52-card order at the reduced-motion cadence.
    await expect(page.locator('.deal-summary')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.header-phase')).toHaveText('本副结束');
    const position = page.locator('.trial-playback-position');
    await expect(position).toHaveText('52 / 52');

    await page.getByRole('button', { name: '后退一手' }).click();
    await expect(position).toHaveText('51 / 52');
    await expect(page.locator('.deal-summary')).toHaveCount(0);
    await page.getByRole('button', { name: '前进一手' }).click();
    await expect(position).toHaveText('52 / 52');
    await expect(page.locator('.deal-summary')).toBeVisible();

    await page.getByRole('button', { name: '重打', exact: true }).click();
    await expect(page.locator('.deal-summary')).toHaveCount(0);
    await expect(page.locator('.header-phase')).not.toHaveText('本副结束');
    await expect(page.locator('.score-board-current .score-value').nth(0)).toHaveText('0');
    await expect(page.locator('.score-board-current .score-value').nth(1)).toHaveText('0');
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
