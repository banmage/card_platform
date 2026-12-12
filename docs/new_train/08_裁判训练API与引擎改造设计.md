# 裁判训练 API 与引擎改造设计

> 文档编号：08  
> 状态：策划基线 v1.0  
> 目标：让训练器能够低成本、可复现、逐座位地驱动**同一个**裁判内核，而不在 `pig-domain` 里塞入训练逻辑。  
> 原则：**扩展公开 API，不复制规则**。

---

## 1. 现状与缺口

### 1.1 现状能力

`packages/pig-domain/src/game.ts` 已经提供：

| 能力 | 现状 |
|---|---|
| 完整五局比赛 | `MatchController.create(NewMatchOptions)` |
| 发牌确定性 | `seed`（64 hex）→ `deriveDealSeed(baseSeed, round, deal)` |
| 试打导入 | `trial: { deals: TrialDealSetup[] }` |
| 逐座位策略 | `strategies` 字段存在，但**只在 `MULTI_SEAT` 生效** |
| 快照/恢复 | `snapshot()` / `restore()` |
| 单人推进 | `advanceAi()`、`playCard(seat, card)`、`advanceToNextDeal()` |
| 决策上下文 | `buildPlayDecisionContext`、`LightingContext` |
| 试打回放 | `seekTrialReplay`、`replayTrialNextPlay` |

### 1.2 关键缺口

| 编号 | 缺口 | 影响 | 优先级 |
|---|---|---|---|
| G1 | `FOUR_AI` 忽略 `options.strategies` | 无法 A=南北 / B=东西 | **P0** |
| G2 | 无公开单副执行器 | 训练器只能用 trial 或手动推进，慢且语义偏 | **P0** |
| G3 | 试打模式不承接上一副结果 | 无法做“任意副数 + 注入分数 + 连续结算” | **P0** |
| G4 | `PlayDecision` 只有 `card` + `reason` | 无法输出结构化 trace | **P1** |
| G5 | 无 `seedSet` / 牌例句柄 | 训练器直接持有明文种子，违反训练规格 | **P1** |
| G6 | 无“单副结束即返回”的结算 API | matchPair 需要按副粒度收集 | **P1** |
| G7 | 决策点与 trace 无统一计数 | 无法校验“决策数 = trace 数” | **P2** |

---

## 2. 改造原则

1. **裁判唯一**：所有新 API 内部复用现有 `createDealState`、`commitPlay`、`finishDeal`、`resolveTrickWinner`、`settleRound` 等。
2. **不改变默认行为**：未传新字段时，`MatchController` 行为与当前完全一致。
3. **逐副优先**：训练的主粒度是“单副”，但单副必须能带真实比分/副数/猪头/胜局。
4. **不泄露内部状态**：新 API 只返回公开结果与当前座位视角的 trace。
5. **可复现**：所有随机都来自显式种子；所有派生都可用相同算法复算。
6. **向后兼容**：旧测试、旧调用方、旧快照继续可用；新增字段可选。

---

## 3. 新公开 API

### 3.1 `DealSetup`（单副输入）

```ts
export interface DealSetup {
  /** 本副唯一标识；不参与规则。 */
  readonly dealId: string;

  /** 四家 13 张手牌；必须 52 张唯一。 */
  readonly hands: Readonly<Record<Seat, readonly CardCode[]>>;

  /** 领出座位。 */
  readonly leaderSeat: Seat;
  readonly leaderSource: 'SPADE_3' | 'PREVIOUS_PIG_CAPTURE' | 'INJECTED';

  /** 本副开始前的小分；必须严格在 (-1000, 1000)。 */
  readonly scoresBefore: TeamValues;
  readonly totalPigHeads: TeamValues;
  readonly wins: TeamValues;

  readonly roundNumber: number;
  readonly dealNumber: number;
  readonly dealLimit: number;

  /** 预设亮牌；FIXED 模式使用。 */
  readonly presetLights?: readonly RevealedLight[];

  /** 训练上下文，仅用于 trace/报告，不进入规则判断。 */
  readonly trainingContext?: TrainingContext;

  /** 逐座位策略；键为座位。 */
  readonly strategies: Readonly<Record<Seat, StrategySession>>;
}
```

### 3.2 `DealRunner`

```ts
export interface DealRunnerOptions {
  readonly setup: DealSetup;
  readonly strategies: Readonly<Record<Seat, StrategySession>>;
  readonly lightingMode?: 'SYSTEM' | 'FIXED' | 'NONE';
  readonly fastFinish?: boolean;
  readonly seed?: string;                  // 仅元数据；手牌是显式的
}

export class DealRunner {
  /** 一次推进到本副结束；内部逐决策调用策略。 */
  static run(options: DealRunnerOptions): Promise<DealResult>;
}
```

> **Phase 1 实现状态（2026-12-11）**：以上静态入口已在 `packages/pig-domain/src/game.ts` 落地，内部复用 `MatchController` 的单副 trial fixture、权威 `calculateDealScore` 与 `settleRoundAfterDeal`；默认 `lightingMode='NONE'`、`fastFinish=false`。`trace` 尚未进入本版本，先保证规则与结算等价，再增量补齐。

### 3.3 `DealResult`

```ts
export interface DealResult {
  readonly dealId: string;
  readonly hands: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly litCards: readonly RevealedLight[];
  readonly playedCards: readonly TrickPlay[];
  readonly capturedCards: Readonly<Record<Seat, readonly CardCode[]>>;
  readonly score: DealScore;
  readonly roundSettlement: RoundSettlement | null;
  readonly flags: {
    readonly threshold: boolean;
    readonly bankrupt: boolean;
    readonly immortal: boolean;
    readonly slam: boolean;
    readonly slamAllLit: boolean;
  };
  readonly teamScoresBefore: TeamValues;
  readonly teamScoresAfter: TeamValues;
  readonly decisions: number;
}
```

> 当前实现返回上述字段；`fastFinish`、`traces` 与 `setup` 的完整回显将在 trace 接入时补齐。单副结算不继承到下一副，`DealRunner` 结束后停在 `DEAL_END`。

### 3.4 `MatchRunner`

```ts
export interface MatchRunnerOptions {
  readonly seed: string;                       // 64 hex
  readonly roundLimit: 5;
  readonly dealLimit: 20;
  readonly fastFinish: boolean;
  readonly binding: TeamStrategyBinding;       // SN/EW 系统绑定
  readonly trace: TraceOptions;
  /** 可选：每局结束回调，用于 matchPair 前缀对齐。 */
  readonly onRoundEnd?: (round: RoundRecord) => void;
  /** 可选：每副结束回调。 */
  readonly onDealEnd?: (deal: DealRecord, result: DealResult) => void;
}

export class MatchRunner {
  static create(options: MatchRunnerOptions): MatchRunner;
  run(): Promise<MatchResult>;
}

export interface MatchResult {
  readonly seed: string;
  readonly rounds: readonly RoundRecord[];
  readonly deals: readonly DealRecord[];
  readonly settlement: MatchSettlement;
  readonly binding: TeamStrategyBinding;
  readonly traces: readonly DecisionTrace[];
}
```

### 3.5 `SeedVault` / `seedSet`

```ts
export interface SeedSetHandle {
  readonly seedSetId: string;
  readonly purpose: 'TRAIN' | 'VALIDATION' | 'RANKING';
  readonly matchCount: number;
  readonly boardsPerMatch: number;
  readonly dealSeedSetHash: string;
  /** 每副的审计哈希；不可反推明文种子。 */
  readonly dealSeedHashPerBoard: readonly string[];
}

export interface SeedVault {
  /** 生成或加载 seedSet；返回句柄，不返回明文种子。 */
  createSeedSet(input: {
    seedSetId: string;
    purpose: SeedSetHandle['purpose'];
    matchCount: number;
    boardsPerMatch: number;
    masterKey: string;
  }): SeedSetHandle;

  /** 内部使用：裁判拿到明文种子；训练器不可见。 */
  revealDealSeed(seedSetId: string, roundIndex: number, dealIndex: number): string;
}
```

> 第一版可以把 `SeedVault` 实现在 `pig-trainer` 内；裁判只接收 `seed` 明文。训练器与裁判之间用显式接口隔离，禁止训练器把明文种子写进策略观察。

### 3.6 出牌信号系统挂载

信号系统是策略会话的可插拔组件，不属于裁判。A/B 可以挂载同一个实现，也可以各自挂载不同实现；`StrategySession` 只增加可选的信号系统元数据，决策仍只返回 `{ card, reason }`。

```ts
interface PlaySignalSystem {
  readonly id: string;
  readonly version: string;
  readonly description: string;
  /** 出牌前：公开 hint，可经风格 signalBias 影响候选偏好。 */
  hints(context: PlayDecisionContext): readonly StrategyHint[];
  /** 出牌后：公开行为注解，只进入 trace/reason。 */
  annotate(
    context: PlayDecisionContext,
    decision: PlayDecision,
  ): readonly SignalLogEntry[];
}

function createStrategySession(
  extension?: StrategyExtensionProfile | null,
  implementation?: StrategyImplementation,
  options?: { signalSystem?: PlaySignalSystem },
): Promise<StrategySession>;
```

约束：

- `signalSystemId` / `signalSystemVersion` 进入 `configurationHash` 与 trace；
- `v15-core` 默认挂载 `v15-native-signals`（log-only，`λ_sig=0`）；
- `baseline` 默认挂载 `none`，显式挂载后才使用 hint；
- 信号系统只能读公开信息，不得改变合法集合、计分、阈值或隐藏手牌边界；
- 同一信号系统 + 同一风格权重 + 同一输入必须确定性复现。

---

## 4. 逐座位策略改造（P0）

### 4.1 现状

```ts
function resolveStrategies(options: NewMatchOptions) {
  if (options.mode !== 'MULTI_SEAT') {
    const shared = options.strategy ?? createFallbackStrategySession();
    return { S: shared, E: shared, N: shared, W: shared };
  }
  // MULTI_SEAT 才读取 options.strategies
}
```

### 4.2 目标行为

| 模式 | `strategies` 是否生效 | 说明 |
|---|---|---|
| `HUMAN_SOUTH` | 是（非人类座位） | 南家人类，其余用 `strategies` 或 `strategy` |
| `FOUR_AI` | **是** | 四个座位全部按 `strategies` 解析 |
| `MULTI_SEAT` | 是 | 人类座位不调用策略；AI 座位按 `strategies` |

### 4.3 解析规则

```ts
function resolveStrategies(options: NewMatchOptions) {
  const fallback = options.strategy ?? createFallbackStrategySession();
  return Object.fromEntries(
    SEATS.map((seat) => [
      seat,
      options.strategies?.[seat] ?? fallback,
    ]),
  ) as Record<Seat, StrategySession>;
}
```

### 4.4 兼容性

- 未传 `strategies` 时，所有座位共享 `strategy`，与当前一致；
- `MULTI_SEAT` 的人类座位仍由 `humanSeats` 决定，`strategies` 只对 AI 座位生效；
- 不允许“南北共享一个可变会话实例”：同一 `SystemId` 的两个座位必须是两个独立 `StrategySession`；解析函数只负责选择 session，不负责创建。

### 4.5 验收

- [ ] `FOUR_AI` + `strategies={S:A,N:A,E:B,W:B}` → A 只决策南北，B 只决策东西；
- [ ] 共用 `strategy` 的旧调用行为不变；
- [ ] `MULTI_SEAT` 人类座位不调用策略；
- [ ] 每座位会话独立，无共享缓存。

---

## 5. 单副执行器实现策略

### 5.1 复用而非重写

`DealRunner.run()` 内部：

```text
1. 校验 DealSetup（52 张、领出、比分、副数）
2. 用 createDealState 的等价逻辑构造单副状态
3. 亮牌阶段：
   - SYSTEM: 每座位 chooseLighting
   - FIXED: 使用 presetLights
   - NONE: 空亮牌
4. 出牌阶段循环：
   - 当前座位 buildPlayDecisionContext
   - 调 choosePlay
   - 校验 legalCards 包含该牌
   - commitPlay
   - 记录 trace
5. 本副结束：finishDeal，返回 DealResult
```

### 5.2 与 `MatchController` 等价

单副执行器必须与 `MatchController` 在相同输入下产出相同的：

- 亮牌合法性；
- 收墩归属；
- `DealScore`；
- `RoundSettlement`（若触发）；
- 快速收尾判定。

实现上优先**抽取共享内部函数**，而不是复制逻辑。建议把 `createDealState`、`commitPlay`、`finishDeal` 的纯逻辑部分提炼为 `internal/` 模块，由 `MatchController` 和 `DealRunner` 共用。

### 5.3 不改变快照格式

- 单副执行器不引入新的快照格式；
- 如需恢复，使用 `MatchControllerSnapshot` 的兼容子集；
- 训练 trace 与快照分离，trace 不进入规则快照。

---

## 6. 试打模式的关系

### 6.1 保留

`trial` 模式继续服务 Web 导入/回放：

- 从 `playedCards` 还原手牌；
- 保留原始 `scoresBefore`；
- 不把试打结果带入下一副。

### 6.2 新增训练模式

训练不应依赖 trial 的“结果不延续”语义。新增 `DealRunner` / `MatchRunner` 后：

| 场景 | 使用 |
|---|---|
| Web 导入回放 | `trial` |
| 单副训练（注入分数） | `DealRunner` |
| 完整五局 matchPair | `MatchRunner` |
| 在线对战 | `MatchController` |

### 6.3 迁移

- 第一阶段保留 `trial`；
- `DealRunner` 稳定后，可让 `trial` 内部复用同一单副执行逻辑；
- 不删除 `trial` API，避免破坏 Web。

---

## 7. 逐座位策略与绑定

### 7.1 `TeamStrategyBinding`

```ts
export interface TeamStrategyBinding {
  readonly SN: SystemBinding;
  readonly EW: SystemBinding;
}

export interface SystemBinding {
  readonly systemId: 'A' | 'B';
  readonly systemVersion: string;
  readonly behaviorHash: string;
  readonly configHash: string;
  readonly sessions: {
    readonly first: StrategySession;
    readonly second: StrategySession;
  };
}
```

规则：

- `SN.first` = 南，`SN.second` = 北；
- `EW.first` = 东，`EW.second` = 西；
- 两个 session 必须独立实例；
- `MatchRunner` 按座位注入，不按“系统”注入共享实例；
- 换位时只需交换 `SN`/`EW` 的系统绑定。

### 7.2 默认绑定

```ts
const DEFAULT_BINDING = {
  SN: { systemId: 'A', ... },
  EW: { systemId: 'B', ... },
};
```

但这是产品默认，不是规则；训练可任意交换。

---

## 8. 决策轨迹挂钩

### 8.1 现状

`PlayDecision` 只有：

```ts
interface PlayDecision {
  readonly card: CardCode;
  readonly reason: string;
}
```

> 2026-12-11 MVP 已用“代理会话 + 计算上下文”的方式在 `pig-trainer` 落地出牌轨迹与一步反事实，见 [17 决策轨迹与残局反事实分析](./17_决策轨迹与残局反事实分析.md)。本节的可选 `choosePlayWithTrace` 仍作为后续策略私有轨迹（候选评分、任务计划、概率快照）的扩展方向，不阻塞当前分析。

### 8.2 兼容扩展

方案：**可选 traced 接口**，不破坏旧策略。

```ts
export interface TracedStrategySession extends StrategySession {
  choosePlayWithTrace(context: PlayDecisionContext): {
    decision: PlayDecision;
    trace: DecisionTracePayload;
  };
  chooseLightingWithTrace(
    hand: readonly CardCode[],
    context?: LightingContext,
  ): {
    decision: LightingDecision;
    trace: DecisionTracePayload;
  };
}

export function isTracedStrategy(session: StrategySession): session is TracedStrategySession {
  return typeof (session as TracedStrategySession).choosePlayWithTrace === 'function';
}
```

### 8.3 裁判侧行为

```text
if (isTracedStrategy(session) && trace.enabled) {
  const { decision, trace } = session.choosePlayWithTrace(ctx);
  result.traces.push(buildTrace(trace, ctx, decision));
} else {
  const decision = session.choosePlay(ctx);
  result.traces.push(minimalTrace(ctx, decision));
}
```

### 8.4 `DecisionTracePayload`

策略层返回**策略私有**的部分：

```ts
interface DecisionTracePayload {
  readonly taskPlan?: TaskPlan;
  readonly probability?: {
    readonly reference: ProbabilityEstimateSet;
    readonly policy: ProbabilityEstimateSet | null;
    readonly useForDecision: 'REFERENCE' | 'POLICY';
  };
  readonly risk?: RiskSnapshot;
  readonly candidates: readonly CandidateTrace[];
  readonly fallback: 'NONE' | 'ERROR' | 'MISSING_CONTEXT' | 'TIMEOUT';
  readonly warnings?: readonly string[];
}
```

裁判层补充公开字段：

- `seat`、`systemId`、`team`、`phase`、`trickIndex`、`playIndex`；
- `legalActions`；
- `observationHash`；
- `behaviorHash`、`configHash`；
- `chosen`；
- `latencyMs`；
- `codeVersion`。

### 8.5 约束

- trace 不得包含其他座位手牌；
- trace 不得包含明文种子；
- trace 大小必须可控：候选默认只记录 top N（建议 4）；
- trace 采样率可配置，默认训练 100%、在线 1%；
- 无 traced 接口时，仍生成最小 trace（chosen、legal、reason、耗时）。

---

## 9. `seedSet` 与可复现

### 9.1 派生规则

现有裁判用：

```text
dealSeed = SHA-256(baseSeed + ":deal:" + roundNumber + ":" + dealNumber)
```

这与训练规格的“按局分段、同 seedSet 正配/反配”兼容：

- 两场 matchPair 使用同一 `matchSeed`；
- 第 k 局第 d 副在两场中种子相同；
- 即使第 1 局长度不同，第 2 局仍对齐。

### 9.2 训练器侧

```text
seedSet[k][j] = HMAC-SHA256(seedSetMasterKey, "deal" || seedSetId || k || j)
```

- `seedSetMasterKey` 只存在训练器/种子保管器；
- 裁判接收 `dealSeed` 明文，但训练器不把明文传给策略；
- 样本只记录 `seedHash`、`seedRef`、`dealSeedHash`；
- `TRAIN` / `VALIDATION` / `RANKING` 使用不同 `masterKey`。

### 9.3 审计

- `seedSetId`、`dealSeedSetHash`、`dealSeedHashPerBoard` 写入报告；
- `dealSeedHash` 加盐，不可离线反推；
- 同一 `seedSetId` 不得跨用途。

---

## 10. 比赛推进 API 的补充

### 10.1 需要公开的最小推进面

为训练器/回放提供：

| API | 用途 |
|---|---|
| `currentDealIndex` | 当前副序号 |
| `currentRoundIndex` | 当前局序号 |
| `canAdvanceDeal()` | 是否可进入下一副 |
| `advanceToNextDeal()` | 现有 |
| `settleCurrentTrick()` | 现有 |
| `advanceAi()` | 现有 |
| `authoritativeHands()` | 结束后复盘（不得给策略） |
| `recommendCardDecision(seat)` | 推荐/影子模式 |

### 10.2 不建议公开

- 内部 `hands` 可变引用；
- `lightingState` 可变对象；
- 任何可直接改写规则状态的 setter。

### 10.3 单副结束信号

`DealRunner` 内部需要知道“本副结束”：

- 复用 `finishDeal`；
- 返回 `DealResult`；
- 不在 `MatchController` 上暴露“半结算”状态，避免状态机分叉。

---

## 11. 兼容性与迁移

### 11.1 兼容矩阵

| 变更 | 旧调用 | 新调用 | 兼容策略 |
|---|---|---|---|
| `strategies` 在 `FOUR_AI` 生效 | 不传 | 传 | 不传时行为不变 |
| `DealRunner` | 不存在 | 新增 | 纯新增 |
| `MatchRunner` | 不存在 | 新增 | 纯新增 |
| `TracedStrategySession` | 旧 session | 可选实现 | 运行时检测 |
| `DecisionTrace` | 无 | 可选输出 | `trace.enabled=false` 时不产生 |
| `seedSet` | 无 | 新增 | 训练器内部 |

### 11.2 快照版本

- `MatchControllerSnapshot.version` 保持 1；
- 新增 trace 不进入快照；
- 新增绑定元数据写入独立 `MatchMetadata`，不写入规则快照；
- 如未来需要快照携带绑定，提升到 `version=2`，保留 `restore` 对 v1 的兼容。

### 11.3 测试

- 现有 555 个测试必须全绿；
- 新增 `DealRunner` 等价测试：与 `MatchController` 逐决策对比；
- `FOUR_AI` 逐座位策略测试；
- trace 数量 = 决策数；
- 同 seed 同配置重放一致。

---

## 12. 实施顺序

```text
Step 1: 修 resolveStrategies（P0）
Step 2: 抽取 createDealState/commitPlay/finishDeal 的共享内部函数
Step 3: 新增 DealSetup/DealResult/DealRunner
Step 4: 新增 MatchRunner + TeamStrategyBinding
Step 5: 新增 traced 接口与最小 trace
Step 6: 接入 SeedVault（训练器侧）
Step 7: 等价测试、回归、性能
```

### 12.1 每步退出门槛

| 步骤 | 门槛 |
|---|---|
| 1 | 四 AI 可 A/B 分座位；旧测试全绿 |
| 2 | 无行为变化；单副结果与 MatchController 一致 |
| 3 | 单副执行器 100% 等价；52 张校验 |
| 4 | matchPair 可跑通；按局前缀对齐 |
| 5 | trace 完整；无隐藏信息 |
| 6 | 训练器不持有明文种子进入策略 |
| 7 | p95 延迟、确定性、回归全绿 |

---

## 13. 验收标准

- [ ] `FOUR_AI` 支持逐座位策略；
- [ ] `DealRunner` 与 `MatchController` 同输入同结果；
- [ ] `MatchRunner` 支持同 seed 正配/反配；
- [ ] `DealSetup` 可注入比分/副数/猪头/胜局/领出；
- [ ] 首副 ♠3 领出校验；
- [ ] `scoresBefore` 严格在 `(-1000, 1000)`；
- [ ] trace 数量 = 决策数；
- [ ] trace 不含隐藏手牌/明文种子；
- [ ] 旧 `trial` 行为不变；
- [ ] 旧快照可恢复；
- [ ] 555 个既有测试全绿；
- [ ] 新增测试覆盖等价性、隔离性、确定性、性能。

**下一步**：阅读 `09_在线部署与座位绑定规范.md`，确认 A/B 如何绑定队伍、冻结与回退。
