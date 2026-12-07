# `apps/web`：第一阶段牌桌纵向切片

Vue 3 + Vite + TypeScript 的本地牌桌与策略包面板。规则和策略来自平台包，不复制 `gongzhu_mvp` 的 domain/store。

## 命令

```bash
npm run dev            # http://localhost:5173（根目录 alias，等同 npm run dev:web）
npm run typecheck:web
npm run build:web
npm run test --workspace @card-platform/web
npm run test:e2e:web
npm run test:e2e:web:update   # 仅在确认视觉变更后更新截图基线
```

端到端测试使用固定 seed，保证发牌、亮牌阶段和截图可复现。调试本地对局时也可以访问
`http://localhost:5173/?seed=<64 位十六进制>`，同一种子会得到相同的整盘发牌序列。

截图验收需要系统中文字体（例如 Ubuntu 的 `fonts-wqy-zenhei`）；缺少 CJK 字体时中文会渲染为方框，
截图基线无法稳定复现。

## 当前能力

- 真人南家 + 三家 AI，或四 AI 自动对局；整盘固定 5 局，必须打满，不提前结束。
- 发牌动画、亮牌、出牌、墩结算、每副详情和盘终结果（胜局、总猪头、最后一局猪头/小分与裁决依据）。
- 牌副详情与上一副预览显示四家个人小分拆解（基础/亮牌/全红/窝猪/变压器/正式分）；牌副详情额外列出四家所得“货”（仅猪、羊、变与红桃，普通计分无关牌不列）。牌桌“本局累计”是队伍累计小分，不是单副个人分。
- 牌副复盘支持导出打牌数据：可导出当前副、当前整局或全部已完成局；导出内容含东南西北家的玩家/队伍标识、本副亮牌前小分、原始亮牌、逐张出牌及该副的人工纠错标注，不含推荐和解释数据。
- 牌副复盘支持人工纠错标注：点击逐墩出牌表中的任意一张牌，弹出纠错标记对话框；系统按当时手牌、已出牌和亮牌状态重新计算合法动作，列出当时可出的其他牌张。选定纠错牌并点击“确定”后，填写原出牌错误理由（必填）和新推荐理由（可选），可随时“放弃”或“提交标记”。标注仅作为独立人工标签，不改写原始出牌、回放、计分或策略结果。
- 纠错标注按当前对局隔离保存在浏览器 `localStorage`（键名 `gongzhu:deal-corrections:v1`）；使用 `?seed=` 固定种子的对局刷新后仍可读回同一批标注。导出打牌数据时，标注随对应副的 `deals[].corrections` 一并导出，包含 `playIndex`、墩/手序号、座位、原牌、纠错牌、原错误理由和新推荐理由，便于真人标注数据回流与 AI 训练/离线评估。当前版本尚未把标注同步到服务端。
- 已出牌详情支持按“局 / 副”选择查看；逐墩出牌表按 `北→西→南→东` 循环表头排列，每墩从领出座位起按实际出牌顺序占位、空位留空，并从第一墩开始展示。
- 发牌 seed 先经 HMAC-SHA256 扩展再初始化 PRNG，同一 seed 可复现，且避免稀疏 seed 造成花色缺门分布偏置。
- 牌局命中快速收尾条件（剩余牌无计分牌，或领出者剩余牌均为同花色最大牌）时，引擎按固定牌序补齐剩余出牌并结算，最终计分与画猪头不变；`fastFinish: false` 可关闭。
- 每副结算后进入 `DEAL_END` 暂停，牌桌右下方显示「下一副」按钮，点击后继续下一副或下一局；四 AI 与托管模式自动继续。
- 真人席本地推荐箭头：只从合法动作中选择，只读展示，不改变正式出牌；可在牌桌关闭。亮牌阶段默认预选策略推荐的亮牌（仍可手动调整或一键“不亮”）；出牌阶段悬浮推荐牌会显示命中的策略条款和玩家视角动态（当前主要矛盾、威胁信息、关键牌判断）。
- 浏览器内内存 `StrategyRegistry`：内置包载入、ZIP 导入/导出、校验、启停、卸载/清理。
- 创建/导入/导出 Profile，编辑时保存为新 revision，删除单条 revision 或整个用户策略包；绑定 AI 席，开局冻结。
- 策略说明与审核：分开显示“规则基线”“包参数”“policy.json 声明式规则”和“我的 Profile”，参数使用可读名称与作用说明；可展开查看 policy、Schema、默认值、预设和 Profile 原文。
- 执行模型显示为 `PARAMETER_ADAPTER`；策略面板同时说明默认 `v15-core`（`NATIVE_V15_CORE`，V1.5-lite，非完整 V1.5）与可回退的 `baseline`，并列出生效/未生效范围。未支持参数的包不能启用。
- V1.5-lite 当前覆盖亮牌核心、出牌核心和只记日志的 7 条信号；`λ_sig=0`，PBS/HCE/StateValue/TL 与信号评分尚未生效。
- 无绑定策略包的牌局可用 `VITE_STRATEGY_IMPL=v15-core|baseline` 切换实现；默认已切换为 `v15-core`。绑定策略包的牌局仍按 `PARAMETER_ADAPTER` 执行 `baseline` + Profile，避免丢失出牌参数语义。Node 侧使用 `CARD_PLATFORM_STRATEGY_IMPL`，并可用 `npm run strategy -- ab --seeds 100 --deals 1` 复跑 A/B。调优后 A/B 已通过尾部风险不劣化检查（破产局 1 vs 14），`baseline` 保留为回退与 A/B 基准。
- `prefers-reduced-motion` 下跳过发牌动画并缩短墩展示；推荐箭头可关闭。

## 边界

- 刷新页面会恢复内置包，不伪造服务端权威状态。
- 浏览器不引入 `node:fs`/`node:path`；Node 持久化在 `@card-platform/strategy-runtime/node`。
- 视觉/资产来源与许可见 [UI-MIGRATION.md](./UI-MIGRATION.md)。
