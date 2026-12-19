import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Fixed seed keeps the dealt hand, lighting phase and screenshots reproducible.
// The same seed is accepted by the UI as `?seed=<64 hex chars>`.
const FIXED_SEED = '0'.repeat(63) + '1';
const TRIAL_FIXTURE = fileURLToPath(new URL('./fixtures/trial-match.json', import.meta.url));

async function openSystemManager(
  page: import('@playwright/test').Page,
  tab: 'systems' | 'parameters' = 'systems',
): Promise<void> {
  await page.getByRole('button', { name: '策略与信号' }).click();
  if (tab === 'parameters') {
    await page.getByRole('tab', { name: '参数化策略' }).click();
  }
}

async function openTeamEditor(page: import('@playwright/test').Page): Promise<void> {
  const toggle = page.getByRole('button', { name: /调整配置|收起配置/ });
  if ((await toggle.getAttribute('aria-expanded')) === 'false') {
    await toggle.click();
  }
}

test.describe('phase-1 table vertical slice', () => {
  test('runs one complete single-deal training with both mirrored runs', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: '策略训练' }).click();
    await expect(page.getByRole('heading', { name: '单副牌训练' })).toBeVisible();

    await page.getByLabel('训练副数（强度）').fill('1');
    await page.getByRole('button', { name: '开始单副训练' }).click();

    await expect(page.locator('.result-table tbody tr').first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.result-meta')).toContainText('1 副');
    await expect(page.locator('.pair-detail-row')).toBeVisible();
    await expect(page.locator('.run-detail-table tbody tr')).toHaveCount(2);
    await expect(page.locator('.run-detail-table tbody tr').nth(0)).toContainText('A 系统南北 / B 系统东西');
    await expect(page.locator('.run-detail-table tbody tr').nth(1)).toContainText('B 系统南北 / A 系统东西');
    await expect(page.locator('.detail-hands .hands-compass .hand-card')).toHaveCount(4);

    await page.locator('.run-detail-table').getByRole('button', { name: '回放①' }).click();
    await expect(page.locator('.card-table')).toBeVisible();
    await expect(page.getByRole('group', { name: '导入牌副回放控制' })).toBeVisible();
    await expect(page.locator('.trial-playback-position')).toHaveText('0 / 52');
    await expect(page.locator('.training-replay-bar')).toBeVisible();

    await page.getByRole('button', { name: '播放回放' }).click();
    await expect(page.locator('.trial-playback-position')).toHaveText('52 / 52', { timeout: 20_000 });
    await expect(page.locator('.deal-summary')).toBeVisible();

    await page.getByRole('button', { name: '返回训练结果' }).click();
    await expect(page.locator('.run-detail-table tbody tr')).toHaveCount(2);
    await expect(page.locator('.training-replay-bar')).toHaveCount(0);
  });

  test('runs single-deal training and opens a recorded replay', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: '策略训练' }).click();
    await expect(page.getByRole('heading', { name: '单副牌训练' })).toBeVisible();

    await page.getByLabel('训练副数（强度）').fill('2');
    await page.getByRole('button', { name: /开始训练 2 副/ }).click();
    await expect(page.locator('.result-table tbody tr')).toHaveCount(2, { timeout: 30_000 });
    await expect(page.locator('.summary-card').filter({ hasText: 'ΔDeal 均值' })).toBeVisible();

    await page.locator('.result-table tbody tr').first().getByRole('button', { name: '回放①' }).click();
    await expect(page.locator('.card-table')).toBeVisible();
    await expect(page.getByRole('group', { name: '导入牌副回放控制' })).toBeVisible();
  });

  test('saves a trained strategy system and mounts it to both teams', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: '策略训练' }).click();
    await expect(page.getByRole('heading', { name: '单副牌训练' })).toBeVisible();

    await page.getByLabel('训练副数（强度）').fill('1');
    await page.getByRole('button', { name: '开始单副训练' }).click();
    await expect(page.locator('.result-table tbody tr').first()).toBeVisible({ timeout: 30_000 });

    await page.getByRole('button', { name: '保存为策略系统' }).click();
    await page.getByLabel('系统名称').fill('E2E 训练系统');
    await page.getByLabel('系统 ID（留空自动生成）').fill('trained.e2e');
    await page.getByRole('button', { name: '保存策略系统' }).click();
    await expect(page.getByText(/已保存「E2E 训练系统」v1/)).toBeVisible();
    await page.getByRole('button', { name: '关闭' }).click();

    await page.getByRole('button', { name: '← 返回主页' }).click();
    await openSystemManager(page);
    await expect(page.getByRole('heading', { name: '策略与信号' })).toBeVisible();
    await page.getByRole('button', { name: '← 返回开局' }).click();
    await openTeamEditor(page);
    const snMount = page.getByLabel('南北队策略（S/N）');
    const ewMount = page.getByLabel('东西队策略（E/W）');
    await snMount.selectOption('system:trained.e2e@1');
    await ewMount.selectOption('system:trained.e2e@1');
    await expect(snMount).toHaveValue('system:trained.e2e@1');
    await expect(ewMount).toHaveValue('system:trained.e2e@1');

    await page.getByLabel('对局模式').selectOption('FOUR_AI');
    await page.getByRole('button', { name: '新建对局', exact: true }).click();
    await expect(page.locator('.card-table')).toBeVisible();
  });

  test('edits and deletes an O system policy into new versions', async ({ page }) => {
    await page.goto('/');
    await openSystemManager(page);
    await expect(page.getByRole('heading', { name: '策略与信号' })).toBeVisible();
    const panel = page.locator('.strategy-systems');
    await expect(panel.getByRole('heading', { name: 'O 系统（原始）' })).toBeVisible();
    await expect(panel.locator('.policy-row')).toHaveCount(7);

    const pigPolicy = panel.locator('.policy-row').filter({ hasText: '亮猪条件' });
    await pigPolicy.getByRole('button', { name: '编辑' }).click();
    await panel.getByLabel('名称').fill('亮猪增强');
    await panel.getByLabel('自然语言说明').fill('当手牌持有猪且牌型安全时，主动亮猪施压。');
    await panel.getByRole('button', { name: '保存并生成新版本' }).click();
    await expect(panel.getByText(/已保存策略 light.pig/)).toBeVisible();
    await expect(panel.locator('#panel-strategy .version-picker select')).toHaveValue('2');
    await expect(
      panel.locator('.policy-row').filter({ hasText: '亮猪增强' }),
    ).toContainText('主动亮猪施压');

    page.once('dialog', (dialog) => dialog.accept());
    await panel
      .locator('.policy-row')
      .filter({ hasText: '亮猪增强' })
      .getByRole('button', { name: '删除' })
      .click();
    await expect(panel.getByText(/已删除策略 light.pig/)).toBeVisible();
    await expect(panel.locator('#panel-strategy .version-picker select')).toHaveValue('3');
    await expect(panel.getByText('亮猪增强')).toHaveCount(0);
  });

  test('edits the signal system and mounts a pinned signal version per team', async ({ page }) => {
    await page.goto('/');
    await openSystemManager(page);
    const panel = page.locator('.strategy-systems');
    await panel.getByRole('tab', { name: '信号系统' }).click();

    await expect(panel.getByRole('heading', { name: 'O 信号（原始）' })).toBeVisible();
    await expect(panel.locator('.signal-card')).toHaveCount(4);
    await expect(panel.locator('#panel-signal').getByText('S-01', { exact: true })).toBeVisible();

    page.once('dialog', (dialog) => dialog.accept());
    await panel.getByRole('button', { name: '切换为影响选牌' }).click();
    await expect(panel.getByText(/已切换为影响选牌/)).toBeVisible();
    await expect(panel.locator('#panel-signal .version-picker select')).toHaveValue('2');
    await expect(panel.locator('#panel-signal .version-facts')).toContainText('影响选牌');

    await panel.getByRole('tab', { name: '策略系统' }).click();
    await expect(panel.getByText('信号信任（只引用，不编辑信号定义）')).toBeVisible();

    await page.getByRole('button', { name: '← 返回开局' }).click();
    await openTeamEditor(page);
    await page.getByLabel('南北队信号（S/N）').selectOption('signal:s.o-original@2');
    await page.getByLabel('东西队信号（E/W）').selectOption('signal:s.o-original@2');
    await page.getByLabel('对局模式').selectOption('FOUR_AI');
    await page.getByRole('button', { name: '新建对局', exact: true }).click();

    await expect(page.locator('.frozen-mounts')).toHaveCount(0);
    await page.locator('.seat-north .seat-plate').hover();
    await expect(page.locator('.seat-north .seat-info-tip')).toContainText('s.o-original');
    await expect(page.locator('.seat-north .seat-info-tip')).toContainText('v2');
    await expect(page.locator('.seat-north .seat-info-tip')).toContainText('影响选牌');

    // Publishing a new version affects the next match, never the frozen one.
    await page.getByRole('button', { name: '拱猪🐷GongZhu' }).click();
    await expect(page.getByRole('heading', { name: '开始一场拱猪' })).toBeVisible();
    await openSystemManager(page);
    await panel.getByRole('tab', { name: '信号系统' }).click();
    page.once('dialog', (dialog) => dialog.accept());
    await panel.getByRole('button', { name: '切换为只记录' }).click();
    await expect(panel.getByText(/已切换为只记录/)).toBeVisible();
    await expect(panel.locator('#panel-signal .version-picker select')).toHaveValue('3');

    await page.getByRole('button', { name: '← 返回开局' }).click();
    await openTeamEditor(page);
    await page.getByLabel('南北队信号（S/N）').selectOption('signal:s.o-original@3');
    await page.getByLabel('东西队信号（E/W）').selectOption('signal:s.o-original@3');
    await page.getByRole('button', { name: '新建对局', exact: true }).click();
    await page.locator('.seat-north .seat-plate').hover();
    await expect(page.locator('.seat-north .seat-info-tip')).toContainText('s.o-original');
    await expect(page.locator('.seat-north .seat-info-tip')).toContainText('v3');
    await expect(page.locator('.seat-north .seat-info-tip')).toContainText('只记录');
  });

  test('blocks a match when an explicitly mounted signal implementation is missing', async ({
    page,
  }) => {
    const now = '2026-01-01T00:00:00.000Z';
    const signal = {
      id: 'S-99',
      name: '缺失实现信号',
      description: 'E2E 注入。',
      implementationId: 'missing-implementation',
      direction: 'BOTH',
      publicBasis: 'E2E 测试。',
      defaultConfidence: 0.5,
      confidenceParams: {},
      revokeCondition: 'E2E 测试。',
      enabled: true,
      createdAt: now,
      updatedAt: now,
    };
    const payload = {
      schemaVersion: 1,
      systems: [
        {
          schemaVersion: 1,
          id: 's.e2e-missing',
          name: 'E2E 缺失实现',
          description: 'E2E 注入的系统。',
          createdAt: now,
          updatedAt: now,
          versions: [
            {
              schemaVersion: 1,
              version: 1,
              label: '缺失实现',
              description: '引用了不存在的实现。',
              hintMode: 'NONE',
              signals: [signal],
              parameters: {},
              source: { kind: 'MANUAL' },
              createdAt: now,
              configHash: 'sha256:e2e-missing',
            },
          ],
        },
      ],
    };
    await page.addInitScript((raw) => {
      window.localStorage.setItem('card-platform.signal-systems.v1', raw);
    }, JSON.stringify(payload));

    await page.goto('/');
    await openTeamEditor(page);
    await page.getByLabel('南北队信号（S/N）').selectOption('signal:s.e2e-missing@1');

    await expect(page.locator('.team-config .mount-alert .mount-error')).toContainText(
      'missing-implementation',
    );
    await expect(page.getByRole('button', { name: '新建对局', exact: true })).toBeDisabled();
  });

  test('loads bundled packages, creates a profile, binds and starts a match', async ({ page }) => {
    await page.goto(`/?seed=${FIXED_SEED}`);
    await openSystemManager(page, 'parameters');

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

    await page.getByRole('button', { name: '← 返回开局' }).click();
    await page.locator('.welcome-panel').getByRole('button', { name: '新建对局' }).click();
    await expect(page.locator('.card-table')).toBeVisible();
    const header = page.locator('.header-match-info');
    await expect(header).toContainText('第 1 盘');
    await expect(header).toContainText('第 1 局');
    await expect(header).toContainText('第 1 副');
    await expect(header).toContainText('第 1 墩');
    await expect(header).not.toContainText('/ 5');
    await expect(header).not.toContainText('/ 20');
    await expect(header).not.toContainText('V1.5');
    await expect(page.locator('.lighting-submit')).toBeVisible();
    await expect(page.getByText('推荐', { exact: true })).toBeVisible();

    await expect(page).toHaveScreenshot('table-lighting.png', {
      fullPage: true,
      animations: 'disabled',
    });
  });

  test('submits lighting and reaches the playing phase with a fixed seed', async ({ page }) => {
    await page.goto(`/?seed=${FIXED_SEED}`);
    await page.locator('.welcome-panel').getByRole('button', { name: '新建对局' }).click();
    await expect(page.locator('.lighting-submit')).toBeVisible();
    // Hidden lighting: no seat may expose a submission, a lit card or a card
    // back before the atomic reveal.
    await expect(page.locator('.seat-lit-cards')).toHaveCount(0);
    await expect(page.locator('.lit-card')).toHaveCount(0);
    await expect(page.getByText('已亮', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: '不亮' }).click();
    await expect(page.locator('.lighting-submit')).toHaveCount(0);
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

    await expect(page.locator('.lighting-submit')).toBeVisible();
    await expect(page.locator('.lighting-recommendation-grade')).toContainText(/^L-[SABCDV]$/);
    await expect(page.locator('.lighting-recommendation-heuristic')).toHaveText('启发式，未校准');
    const selectedLight = page.locator('.hand.pos-S .card-slot.light-selected');
    await expect(selectedLight).toHaveCount(1);
    await expect(selectedLight).toHaveAttribute('title', /羊/);
    await expect(selectedLight.locator('.card-flag')).toHaveText('亮');
    await expect(selectedLight).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, -24)');
    await expect(selectedLight).toHaveCSS('z-index', '1');
    await expect(page.getByRole('button', { name: '提交亮牌' })).toBeVisible();
    await expect(page.locator('.lighting-skip')).toBeVisible();

    await page.getByRole('button', { name: '提交亮牌' }).click();
    await expect(page.locator('.lighting-submit')).toHaveCount(0);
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

    await recommended.locator('.pc').click({ position: { x: 24, y: 20 } });
    const selectedPlay = page.locator('.hand.pos-S .card-slot.selected');
    await expect(selectedPlay).toHaveCount(1);
    await expect(selectedPlay).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, -24)');
    await expect(selectedPlay).toHaveCSS('z-index', '1');
  });

  test('opens the dynamic holding analysis during lighting', async ({ page }) => {
    const seed = '0'.repeat(62) + '23';
    await page.goto(`/?seed=${seed}`);
    await page.locator('.welcome-panel').getByRole('button', { name: '新建对局' }).click();
    await expect(page.locator('.lighting-submit')).toBeVisible();

    await page.getByRole('button', { name: '动态分析' }).click();
    await expect(page.getByRole('dialog', { name: '动态持牌分析' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '亮牌前牌情动态' })).toBeVisible();
    await expect(page.locator('.dynamic-analysis-sub')).toContainText('亮牌阶段');
    await expect(page.locator('.status-strip')).toHaveCount(0);
    await expect(page.locator('.external-table tbody tr.external-row')).toHaveCount(52);
    await expect(page.locator('.seat-outlook-table tbody tr')).toHaveCount(8);

    await page.getByRole('button', { name: '关闭动态分析' }).click();
    await expect(page.getByRole('dialog', { name: '动态持牌分析' })).not.toBeVisible();
    await expect(page.getByRole('button', { name: '提交亮牌' })).toBeVisible();
  });

  test('underlines a viewer-held key card in the card overview', async ({ page }) => {
    await page.goto(`/?seed=${FIXED_SEED}`);
    await page.locator('.welcome-panel').getByRole('button', { name: '新建对局' }).click();
    await expect(page.locator('.lighting-submit')).toBeVisible();

    await page.getByRole('button', { name: '动态分析' }).click();
    await expect(page.getByRole('dialog', { name: '动态持牌分析' })).toBeVisible();
    const viewerPigRow = page
      .locator('.external-table tbody tr.external-row.is-viewer')
      .filter({ hasText: '♠Q' });
    await expect(viewerPigRow).toHaveCount(1);
    await expect(viewerPigRow).toHaveClass(/is-key/);
    await expect(viewerPigRow.locator('.suit-mark')).toHaveCSS('text-decoration-line', 'underline');
    await expect(viewerPigRow.locator('.card-rank')).toHaveCSS('text-decoration-line', 'underline');
  });

  test('opens the dynamic holding analysis with external cards and seat outlooks', async ({ page }) => {
    const seed = '0'.repeat(62) + '23';
    await page.goto(`/?seed=${seed}`);
    await page.locator('.welcome-panel').getByRole('button', { name: '新建对局' }).click();
    await expect(page.locator('.lighting-submit')).toBeVisible();
    await page.getByRole('button', { name: '提交亮牌' }).click();
    await expect(page.locator('.lighting-submit')).toHaveCount(0);
    await expect(page.getByText(/轮到你出牌/)).toBeVisible();

    await page.getByRole('button', { name: '动态分析' }).click();
    await expect(page.getByRole('dialog', { name: '动态持牌分析' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '当前出牌动态' })).toBeVisible();
    await expect(page.locator('.dynamic-analysis-sub')).toContainText('第 1 墩 · 第 4 手');
    await expect(page.locator('.dynamic-analysis-sub')).not.toContainText('采样世界');
    await expect(page.locator('.status-strip')).toHaveCount(0);
    await expect(page.getByText('亮牌摘要')).toHaveCount(0);
    await expect(page.getByText('亮牌归属')).toHaveCount(0);
    await expect(page.getByText('外部牌', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '我方手牌分析' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '牌张总览' })).toBeVisible();
    await expect(page.locator('.hand-chip small, .hand-chip i')).toHaveCount(0);
    await expect(page.locator('.external-table tbody tr.external-row .key-mark')).toHaveCount(0);
    await expect(page.getByLabel('排序外部牌')).toHaveCount(0);
    await expect(page.locator('.table-controls select')).toHaveCount(0);
    await expect(page.getByLabel('搜索牌名')).toBeVisible();
    await expect(page.locator('.suit-group-row')).toHaveCount(0);
    expect(
      await page.locator('.external-table thead th').allTextContents(),
    ).toEqual(['序号', '南', '另三家持牌', '东', '北', '西', '确定性']);
    await expect(page.locator('.external-table thead')).not.toContainText('外部(不含南)');
    await expect(page.locator('.external-table tbody tr.external-row.is-viewer')).toHaveCount(13);
    const viewerRow = page.locator('.external-table tbody tr.external-row.is-viewer').first();
    await expect(viewerRow.locator('td').nth(1)).not.toBeEmpty();
    await expect(viewerRow.locator('td').nth(2)).toBeEmpty();
    await expect(page.getByRole('heading', { name: '收齐与风险概率' })).toHaveCount(0);
    await expect(page.locator('.holdings-details')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '各家持牌概览' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '缺门矩阵' })).toHaveCount(0);
    await expect(page.locator('.void-table')).toHaveCount(0);
    await expect(page.locator('.header-badges')).toHaveCount(0);
    await expect(page.getByText('仅推断，非确定事实；合法出牌以规则引擎为准')).toHaveCount(0);
    expect(
      await page.evaluate(() => {
        const tasks = document.querySelector('.tasks-panel');
        const overview = document.querySelector('.analysis-center');
        if (!tasks || !overview) return false;
        return Boolean(
          tasks.compareDocumentPosition(overview) & Node.DOCUMENT_POSITION_FOLLOWING,
        );
      }),
    ).toBe(true);
    await expect(page.locator('.seat-outlook-table .seat-prob-fill')).toHaveCount(20);
    await expect(page.locator('.seat-outlook-table tbody')).not.toContainText('持羊概率');
    await expect(page.locator('.seat-outlook-table tbody')).not.toContainText('持变概率');
    await expect(page.locator('.structure-table thead')).not.toContainText('理论范围');
    await expect(page.locator('.key-card-table tbody tr')).toHaveCount(4);
    await expect(page.locator('.key-card-table thead')).toContainText('原持有');
    await expect(page.locator('.key-card-table thead')).toContainText('首引状态');
    await expect(page.locator('.key-card-table thead')).toContainText('终属');
    await expect(page.locator('.key-card-table thead')).not.toContainText('关键牌');
    await expect(page.locator('.firstlead-row')).toHaveCount(0);
    await expect(page.locator('.structure-table thead')).toContainText('占比或概率');
    await expect(page.locator('.structure-table tbody tr')).toHaveCount(3);
    await expect(page.locator('.structure-notes p')).toHaveCount(3);
    await expect(page.locator('.structure-table tbody')).toContainText('控制');
    await expect(page.locator('.structure-table tbody')).toContainText('陷阱');
    await expect(page.locator('.structure-table tbody')).toContainText('脱手');
    await expect(page.locator('.structure-table')).not.toContainText('P_R');
    await expect(page.locator('.structure-table')).not.toContainText('PH0');
    await expect(page.locator('.structure-table')).not.toContainText('PH1');
    await expect(page.locator('.structure-table')).not.toContainText('PHA');
    await expect(page.locator('.structure-notes')).not.toContainText('红桃结构');
    const keyLitRows = page.locator('.key-card-table tbody tr.is-lit');
    await expect(keyLitRows).toHaveCount(1);
    await expect(keyLitRows.locator('.key-card-face.is-lit')).toHaveCSS(
      'background-color',
      'rgb(246, 201, 69)',
    );
    await expect(keyLitRows.locator('.key-card-face.is-lit')).toHaveCSS(
      'border-top-color',
      'rgb(184, 134, 11)',
    );
    const keyUnlitFaces = page.locator(
      '.key-card-table tbody tr:not(.is-lit) .key-card-face',
    );
    await expect(keyUnlitFaces).toHaveCount(3);
    await expect(keyUnlitFaces.first()).not.toHaveClass(/is-lit/);
    await expect(keyUnlitFaces.first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(page.locator('.fullred-card')).toHaveCount(0);
    await expect(page.locator('.external-table tbody tr.external-row')).toHaveCount(49);
    const seqGroups = await page
      .locator('.external-table tbody')
      .evaluateAll((bodies) =>
        bodies.map((body) =>
          Array.from(body.querySelectorAll('td.seq-cell')).map((cell) =>
            Number(cell.textContent),
          ),
        ),
      );
    for (const seqs of seqGroups) {
      expect(seqs).toEqual(seqs.map((_, index) => index + 1));
    }
    await expect(page.locator('.analysis-left .tasks-panel')).toHaveCount(1);
    await expect(page.locator('.external-table thead th')).toHaveCount(7);
    await expect(page.locator('.external-table thead')).not.toContainText('最可能');
    await expect(page.locator('.external-table thead')).not.toContainText('证据');
    await expect(page.locator('.external-table tbody tr.external-row .probability-cell.is-top').first()).toBeVisible();
    await expect(page.locator('.played-details > summary')).toContainText('已打出牌详情（3 张）');
    await page.locator('.played-details > summary').click();
    await expect(page.locator('.played-table tbody tr.played-row')).toHaveCount(3);
    await expect(page.locator('.seat-outlook-table thead')).toContainText('南');
    await expect(page.locator('.seat-outlook-table thead')).toContainText('东');
    await expect(page.locator('.seat-outlook-table thead')).toContainText('北');
    await expect(page.locator('.seat-outlook-table thead')).toContainText('西');
    await expect(page.locator('.seat-outlook-table tbody')).toContainText('得羊概率');
    await expect(page.locator('.seat-outlook-table tbody')).toContainText('得猪概率');
    await expect(page.locator('.seat-outlook-table tbody')).toContainText('得变概率');
    await expect(page.locator('.seat-outlook-table tbody')).toContainText('已收货');
    await expect(
      page.locator('.seat-outlook-table tbody tr').filter({ hasText: '已收货' }).locator('th'),
    ).toHaveText('已收货');
    await expect(page.locator('.seat-outlook-table tbody')).toContainText('座席分数预估');
    await expect(page.locator('.seat-outlook-table tbody tr')).toHaveCount(8);

    await page.getByLabel('搜索牌名').fill('猪');
    await expect(page.locator('.external-table tbody tr.external-row')).toHaveCount(1);
    await page.locator('.external-table tbody tr.external-row').first().click();
    await expect(page.locator('.detail-hero')).toBeVisible();
    await expect(page.locator('.detail-probabilities')).toHaveCount(0);
    await expect(page.locator('.detail-meta')).toHaveCount(0);
    await expect(page.locator('.detail-panel')).toContainText('主要证据');
  });

  test('edits a profile into a new revision and deletes only that revision', async ({ page }) => {
    await page.goto(`/?seed=${FIXED_SEED}`);
    await openSystemManager(page, 'parameters');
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
    await page.getByLabel('对局模式').selectOption('FOUR_AI');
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
    const home = page.getByRole('button', { name: '拱猪🐷GongZhu' });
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
    await page.getByRole('button', { name: '牌局分析' }).click();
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

  test('publicly displays every actively and automatically lit card after lighting completes', async ({
    page,
  }) => {
    await page.goto(`/?seed=${FIXED_SEED}`);
    const fixture = JSON.parse(readFileSync(TRIAL_FIXTURE, 'utf8')) as {
      deals: Array<Record<string, unknown>>;
      [key: string]: unknown;
    };
    const firstDeal = fixture.deals[0];
    if (!firstDeal) throw new Error('missing trial fixture deal');
    const singleDeal = Buffer.from(
      JSON.stringify({
        ...fixture,
        scope: 'deal',
        deals: [
          {
            ...firstDeal,
            litCards: [
              { seat: 'S', card: 35, isAuto: false },
              { seat: 'S', card: 47, isAuto: false },
              { seat: 'N', card: 25, isAuto: false },
            ],
          },
        ],
      }),
    );

    const chooserPromise = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: '牌局分析' }).click();
    const chooser = await chooserPromise;
    await chooser.setFiles({
      name: 'trial-public-lights.json',
      mimeType: 'application/json',
      buffer: singleDeal,
    });

    await expect(page.locator('.card-table')).toBeVisible();
    await expect(page.locator('.lighting-submit')).toBeVisible();
    // Hidden until the human completes the lighting phase, even though AI
    // seats have already submitted their imported lighting choices.
    await expect(page.locator('.seat-lit-cards')).toHaveCount(0);
    await expect(page.locator('.lit-card')).toHaveCount(0);
    await expect(page.locator('.hand.pos-S .card-slot.light-selected')).toHaveCount(2);

    await page.getByRole('button', { name: '提交亮牌' }).click();
    await expect(page.locator('.lighting-submit')).toHaveCount(0);

    const southLit = page.locator('.seat-lit-cards[aria-label="S 家亮出的牌"]');
    const northLit = page.locator('.seat-lit-cards[aria-label="N 家亮出的牌"]');
    await expect(southLit.locator('.lit-card')).toHaveCount(2);
    await expect(northLit.locator('.lit-card')).toHaveCount(2);
    await expect(southLit.locator('.pc[aria-label="♦J 羊"]')).toBeVisible();
    await expect(southLit.locator('.pc[aria-label="♣10 变压器"]')).toBeVisible();
    await expect(northLit.locator('.pc[aria-label="♥A 红桃A"]')).toBeVisible();
    await expect(northLit.locator('.pc[aria-label="♠Q 猪 自动亮牌"]')).toBeVisible();
    await expect(northLit.locator('.auto-tag')).toHaveCount(1);

    await page.getByRole('button', { name: '动态分析' }).click();
    await expect(page.getByRole('dialog', { name: '动态持牌分析' })).toBeVisible();
    const southLitTransformer = page
      .locator('.external-table tbody tr.external-row.is-viewer.is-lit')
      .filter({ hasText: '♣10' });
    await expect(southLitTransformer).toHaveCount(1);
    const transformerFace = southLitTransformer.locator('.card-face');
    await expect(transformerFace).toHaveCSS('background-color', 'rgb(246, 201, 69)');
    await expect(transformerFace).toHaveCSS('border-top-color', 'rgb(184, 134, 11)');
    await expect(southLitTransformer.locator('.card-lock')).toHaveCount(1);
    expect(
      await page
        .locator('.external-table tbody tr.external-row.is-lit')
        .evaluateAll((rows) =>
          rows.every((row) => {
            const face = row.querySelector('.card-face');
            if (!face) return false;
            let sibling = face.nextElementSibling;
            if (sibling?.classList.contains('auto-lit-bracket')) {
              sibling = sibling.nextElementSibling;
            }
            return sibling?.classList.contains('card-lock') ?? false;
          }),
        ),
    ).toBe(true);
    const autoLitOverviewRow = page
      .locator('.external-table tbody tr.external-row.is-lit')
      .filter({ hasText: '♠Q' });
    await expect(autoLitOverviewRow).toHaveCount(1);
    await expect(autoLitOverviewRow.locator('.auto-lit-bracket')).toHaveCount(2);
    const keyLitFaces = page.locator('.key-card-table tbody .key-card-face.is-lit');
    await expect(keyLitFaces).toHaveCount(4);
    for (const face of await keyLitFaces.all()) {
      await expect(face).toHaveCSS('background-color', 'rgb(246, 201, 69)');
      await expect(face).toHaveCSS('border-top-color', 'rgb(184, 134, 11)');
    }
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
    await page.getByRole('button', { name: '牌局分析' }).click();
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
    await expect(page.locator('.header-match-info')).toContainText('第 13 墩');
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
    await expect(page.locator('.header-match-info')).not.toContainText('第 13 墩');
    await expect(page.locator('.score-board-current .score-value').nth(0)).toHaveText('0');
    await expect(page.locator('.score-board-current .score-value').nth(1)).toHaveText('0');
  });

  test('keeps the strategy panel usable on a narrow viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await openSystemManager(page, 'parameters');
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
