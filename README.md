# 拱猪策略训练与竞技平台（第一阶段）

4 人 2v2 拱猪的在线对局与策略实验平台。南 + 北为 A 队，东 + 西为 B 队，逆时针出牌；产品对局支持 1–4 名真人，空位由 AI 补齐，同时支持四 AI 仿真。

当前 Web 牌桌已完成固定五局对局、逐副详情/复盘与打牌数据导出；主页「策略训练」入口提供独立的单副牌训练页，可配置训练副数与 A/B 系统、查看训练进度与配对结果，并从每一副跳转牌桌回放完整对局。牌副复盘支持人工纠错标注：点击逐墩出牌表中的牌，系统列出当时可出的其他牌张；选定并确认后可填写原出牌错误理由和新推荐理由，标注随导出的 `deals[].corrections` 一并输出，供真人标注数据和 AI 训练/离线评估使用。标注是独立数据层，不改写原始出牌、计分或策略结果。详细说明见 [apps/web/README.md](./apps/web/README.md) 与 [技术设计文档 7.2 节](./docs/第一阶段综合技术设计文档.md)。

## 规则权威

游戏规则以 [对家拱猪·系统开发硬规则 v1.0](./docs/对家拱猪·系统开发硬规则%20v1.0.txt) 为准；[拱猪用户规则说明](./docs/拱猪用户规则说明.txt) 是面向用户的说明，冲突时以硬规则为准。旧 [拱猪单机版规则基线](./docs/.archive/拱猪单机版规则基线文档.txt) 仅作历史差异参照。

- 整盘固定 5 局，必须打满，不因某队提前达到 3 胜而结束。
- 5 局结束后按 **胜局数 → 总猪头 → 最后一局新增猪头 → 最后一局小分 → 判和** 的顺序裁决。
- 每局胜者获得 1 个胜局，平局双方各得 0.5 个胜局。
- 单局最多 20 副；满贯、成仙/破产和画猪头均按硬规则 v1.0 处理。

## 目录

```text
packages/
  pig-domain/         # 牌、发牌、亮牌、合法动作、计分、对局状态机
  pig-strategy/       # 基线策略、参数化 Profile、策略会话与绑定适配
  strategy-runtime/   # 策略包校验、生命周期、租约、默认指针、导入导出
  match-engine/       # 多座位对局编排、协议、房间服务、事件与视图投影
apps/
  web/                # Vue 3 + Vite 牌桌与策略面板
  server/             # Node HTTP + WebSocket 入口
  cli/                # 策略安装、校验、绑定与四 AI 跑局
strategies/           # 内置策略包与样例 Profile
docs/                 # 规则、设计、计划、ADR 与接口规格
```

## 快速开始

需要 Node.js 20+（使用仓库当前 `package-lock.json` 安装依赖）。

```bash
npm install

# 本地牌桌（npm run dev 同义）
npm run dev
# 或显式指定
npm run dev:web

# 本地服务端（开发取票）
CARD_PLATFORM_DEV_TICKETS=1 npm run dev:server

# 四 AI 命令行跑局
npm run strategy -- --help
```

Web 端默认使用本地规则与策略切片；服务端提供权威房间、对局推进、重连/托管、推荐请求和快照恢复。详见 [apps/web/README.md](./apps/web/README.md) 与 [apps/server/README.md](./apps/server/README.md)。

## 测试与检查

```bash
npm test              # Vitest：领域、策略、对局引擎
npm run typecheck     # 服务端/包类型检查
npm run typecheck:web # Web 类型检查
npm run build:web     # Web 生产构建
npm run test:e2e:web  # Playwright 牌桌验收
```

## 文档

完整分类、权威顺序与维护约定见 [文档索引](./docs/README.md)。

- [第一阶段项目开发计划](./docs/第一阶段项目开发计划.md)
- [第一阶段综合技术设计文档](./docs/第一阶段综合技术设计文档.md)
- [第一阶段联网座位规则扩展](./docs/第一阶段联网座位规则扩展.md)
- [拱猪亮牌策略 V1.8（含 V1.8.1 脱手概率修订）](./docs/拱猪亮牌策略_V1.8.md)
- [拱猪出牌策略与信号系统 V1.5.1](./docs/拱猪出牌策略与信号系统_V1.5.1.md)
- [决策任务规划器 V1.6-lite](./docs/决策任务规划器%20V1.6-lite.md)
- [拱猪辅助决策分析模型设计 V3.0](./docs/拱猪辅助决策分析模型设计%20V3.0.md)
- [ADR-0001：第一阶段范围与阶段基线](./docs/adr/ADR-0001-phase-one-scope.md)
- [ADR-0002：第一阶段策略执行模型](./docs/adr/ADR-0002-phase-one-strategy-execution.md)
- [ADR-0003：V1.5-lite 原生策略执行模型](./docs/adr/ADR-0003-v15-lite-native-strategy.md)
