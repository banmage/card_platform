# UI 迁移记录：`gongzhu_mvp@f3b86f2`

本目录是第一阶段牌桌纵向切片。视觉与交互资产来自 `gongzhu_mvp` 的固定基线，业务状态和规则核心已替换为平台包。

## 来源

- 项目：`/home/jlx/project/gongzhu_mvp`
- 基线提交：`f3b86f2`
- 迁移范围：牌桌、座位、手牌、牌面、中央墩区、计分、响应式布局、发牌展示节奏
- 迁移日期：2026-12-04

## 已迁移文件

| 目标 | 来源 | 说明 |
|---|---|---|
| `src/App.vue` | `src/App.vue` | 保留视觉结构与交互节奏；替换 domain/strategy 导入，接入 `StrategyPanel` |
| `src/style.css` | `src/style.css` | 视觉基准；追加策略包面板样式 |
| `src/components/Hand.vue` | `src/components/Hand.vue` | 手牌、选中、推荐箭头 |
| `src/components/PlayingCard.vue` | `src/components/PlayingCard.vue` | 牌面、关键牌图标 |
| `src/components/CapturedCards.vue` | `src/components/CapturedCards.vue` | 已得牌展示 |
| `src/components/SeatLitCards.vue` | `src/components/SeatLitCards.vue` | 亮牌展示 |
| `src/components/TurnArrow.vue` | `src/components/TurnArrow.vue` | 回合指示 |
| `src/components/DealDetailsDialog.vue` | `src/components/DealDetailsDialog.vue` | 每副结算详情 |
| `src/components/PreviousDealPreview.vue` | `src/components/PreviousDealPreview.vue` | 上一副预览 |
| `src/assets/fonts/bridge-suits.ttf` | `src/assets/fonts/bridge-suits.ttf` | 花色字体 |
| `src/assets/fonts/LICENSE.txt` | `src/assets/fonts/LICENSE.txt` | 字体许可，随字体一起迁移 |

## 明确未迁移

- `gongzhu_mvp/src/domain/*`：改用 `@card-platform/pig-domain`。
- `gongzhu_mvp/src/ai/*`：改用 `@card-platform/pig-strategy` 的参数化基线与 `StrategySession`。
- `gongzhu_mvp` 的旧 `MatchController` 实例、store 和页面级状态：未复制；页面只持有平台 `MatchController` 的公开状态。
- 旧 JSON 扩展面板：替换为基于 `@card-platform/strategy-runtime` 的策略包 / Profile 面板。

## 视觉验收

- Playwright 基线：`e2e/table.spec.ts-snapshots/`，覆盖策略面板桌面/窄屏、开局亮牌和出牌阶段。
- 固定 seed `000…001` 保证发牌、亮牌与出牌截图可复现；页面支持 `?seed=<64 hex>`。
- 截图在 WenQuanYi Zen Hei 中文字体下生成；缺少 CJK 字体的环境需先安装字体再更新基线。

## 当前切片边界

- 浏览器使用内存 `StrategyRegistry`，刷新后恢复内置包；服务端权威注册表在 1B 接入。
- 内置包从 `public/strategies/**` 按 manifest 声明逐文件读取，再走与 CLI 相同的 `loadPackage` 校验。
- 策略面板支持 ZIP 包导入/导出、校验、启用/停用、卸载/清理、创建 Profile、导入/导出 Profile、绑定 AI 席。
- 绑定在开局时转成 `StrategySession`；停用或卸载不影响进行中的对局。
- 本期执行模型为 `PARAMETER_ADAPTER`；`policy.json` 只校验和冻结，声明式 filters/scoreTerms 未执行。
