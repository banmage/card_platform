# ADR-0006：训练样本格式兼容 Web 导出

- **状态**：已接受（2026-12-11 评审；含上下文/完整性补充）
- **日期**：2026-12-11
- **决策者**：平台负责人、数据负责人、策略负责人
- **关联文档**：[06 训练数据格式规范](../06_训练数据格式规范.md)、[07 单副训练与换位评估规范](../07_单副训练与换位评估规范.md)
- **上游依据**：[Training & Evaluation Specification v1.0](../../Training%20&%20Evaluation%20Specification%20v1.0.txt)

## 1. 背景

现有 Web 复盘/试打导入已经形成稳定格式：

```ts
interface DealExportData {
  seats: Record<Seat, { name: string; team: string }>;
  scope: 'deal' | 'round' | 'match';
  matchNumber: number;
  roundNumber?: number;
  deals: ExportedDeal[];
}

interface ExportedDeal {
  dealId: string;
  matchNumber: number;
  roundNumber: number;
  dealNumber: number;
  scoresBefore: TeamValues;
  litCards: Pick<RevealedLight, 'seat' | 'card' | 'isAuto'>[];
  playedCards: Pick<TrickPlay, 'seat' | 'card'>[];
  corrections: ExportedCorrection[];
}
```

该格式面向人工复盘，**有意省略**：

- 四家原始手牌（可由 `playedCards` 还原）；
- 本副结束后的比分；
- 收牌；
- 策略推荐。

训练需要：

- 明确手牌与领出；
- 随机局势上下文；
- 可复现种子引用；
- 结果与 trace；
- 完整性哈希。

直接另起一套格式会：

- 无法复用历史导出；
- 无法与 Web 复盘互操作；
- 增加数据迁移成本；
- 容易造成“两份真相”。

## 2. 决策

> **训练样本以现有 Web 导出为基础信封，`deal` 对象保持字段兼容；只追加 `originalHands`、`leaderSeat`、`leaderSource`、`context`、`provenance`、`outcome`、`traces`、`integrity`。**

具体：

1. `schemaVersion: 'training-deal/v1'`；
2. 顶层保留 `seats`、`scope`、`matchNumber`、`roundNumber`；
3. `deal` 保留 `dealId`、`matchNumber`、`roundNumber`、`dealNumber`、`scoresBefore`、`litCards`、`playedCards`、`corrections`；
4. 追加训练必需字段；
5. `context.teamScores` 必须等于 `deal.scoresBefore`；
6. 支持 `fromExportDeal` / `toExportDeal` 往返；
7. 旧导出导入时生成 `synthetic=true` 的推断上下文，并标记 `inferred`；
8. 所有对象使用 canonical JSON + SHA-256。

## 3. 字段映射

| 字段 | 导出 | 训练 | 说明 |
|---|---|---|---|
| `seats` | ✓ | ✓ | 显示名/队伍 |
| `scope` | ✓ | 固定 `deal` | 单样本一付 |
| `matchNumber` | ✓ | ✓ | 盘号 |
| `roundNumber` | 可选 | ✓ | 局号 |
| `dealId` | ✓ | ✓ | `盘_局_副` |
| `dealNumber` | ✓ | ✓ | 副号 |
| `scoresBefore` | ✓ | ✓ | 本副前小分 |
| `litCards` | ✓ | ✓ | 亮牌 |
| `playedCards` | ✓ | ✓ | 出牌 |
| `corrections` | ✓ | ✓ | 人工纠错 |
| `originalHands` | ✗ | ✓ | 训练/回放 |
| `leaderSeat` | 推断 | ✓ | 明确 |
| `leaderSource` | ✗ | ✓ | 来源 |
| `context` | ✗ | ✓ | 随机局势 |
| `provenance` | ✗ | ✓ | 种子/配对 |
| `outcome` | ✗ | 可选 | 结果 |
| `traces` | ✗ | 可选 | 决策轨迹 |
| `integrity` | ✗ | ✓ | 哈希 |

## 4. 理由

| 理由 | 说明 |
|---|---|
| 复用历史资产 | 已有导出/纠错可直接转训练样本 |
| 与 Web 互操作 | 训练样本可回导为可复盘格式 |
| 减少迁移 | 不需要重写导入器 |
| 明确训练必需 | 手牌/领出/上下文/哈希 |
| 可审计 | canonical hash |
| 可扩展 | schema 版本化 |

## 5. 后果

### 5.1 正面

- 历史牌局可进入训练；
- Web 复盘与训练共享语义；
- 数据结构统一，减少转换 bug；
- 便于人工纠错回流。

### 5.2 负面

- `originalHands` 带来隐私/访问控制要求；
- 旧导出缺少上下文，需要推断并标记；
- schema 演进需要兼容策略；
- trace 可能膨胀。

### 5.3 缓解

- 严格访问控制；
- `synthetic`/`inferred` 标记；
- schema 版本化 + 迁移器；
- trace 采样与 top N；
- 校验器拒绝不一致样本。

## 6. 备选方案

| 方案 | 结论 |
|---|---|
| 全新训练格式 | 拒绝：无法复用导出，迁移成本高 |
| 直接用 Web 导出训练 | 拒绝：缺手牌/领出/上下文/哈希 |
| 只存决策点，不存整副 | 拒绝：无法重建与隐藏信息测试 |
| 把种子明文写进样本 | 拒绝：泄漏与可预测 |

## 7. 验收

- [ ] 现有导出可转换为训练样本；
- [ ] 训练样本可导出回 Web；
- [ ] `deal` 基础字段兼容；
- [ ] 52 张唯一、每家 13 张；
- [ ] 首副领出 ♠3；
- [ ] `context.teamScores = deal.scoresBefore`；
- [ ] 哈希可复算；
- [ ] 旧导出推断上下文有标记；
- [ ] 数据集隔离；
- [ ] 策略观察不含 `originalHands`/`seedRef`。

## 8. 状态与后续

本 ADR 已接受，作为训练数据格式基线。若未来需要二进制/列式格式，必须保留 `training-deal/v1` 的语义映射，并新增 ADR。
