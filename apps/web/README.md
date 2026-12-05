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
- 牌副详情与上一副预览显示四家个人小分拆解（基础/亮牌/全红/窝猪/变压器/正式分）；牌桌“本局累计”是队伍累计小分，不是单副个人分。
- 发牌 seed 先经 HMAC-SHA256 扩展再初始化 PRNG，同一 seed 可复现，且避免稀疏 seed 造成花色缺门分布偏置。
- 真人席本地推荐箭头：只从合法动作中选择，只读展示，不改变正式出牌；可在牌桌关闭。
- 浏览器内内存 `StrategyRegistry`：内置包载入、ZIP 导入/导出、校验、启停、卸载/清理。
- 创建/导入/导出 Profile，绑定 AI 席，开局冻结。
- 执行模型显示为 `PARAMETER_ADAPTER`；未支持参数的包不能启用。
- `prefers-reduced-motion` 下跳过发牌动画并缩短墩展示；推荐箭头可关闭。

## 边界

- 刷新页面会恢复内置包，不伪造服务端权威状态。
- 浏览器不引入 `node:fs`/`node:path`；Node 持久化在 `@card-platform/strategy-runtime/node`。
- 视觉/资产来源与许可见 [UI-MIGRATION.md](./UI-MIGRATION.md)。
