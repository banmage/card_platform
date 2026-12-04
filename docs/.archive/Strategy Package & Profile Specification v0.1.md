# Strategy Package & Profile Specification v0.1（草稿）

> **已被 v0.2 取代**：本文件仅保留为历史草稿，请以《Strategy Package & Profile Specification v0.2》为准。

> **性质**：下游规格草稿，补充《Strategy Interface Specification v1.0》与 TDD v1.1 中未覆盖的部分：默认策略、声明式策略格式、策略配置（Profile）、卸载语义、PK 绑定。 **权威顺序**：`R-xx` > 合法出牌集合 > 规则基线 > TDD v1.1 > Strategy Interface Spec > 本规格。冲突时以前者为准。 **适用范围**：拱猪 MVP（`gameId=pig`）。多游戏仅预留字段。 **状态**：草稿，待确认的问题见第 14 章。

## 1. 目标与非目标

**目标**

1. 系统出厂带一份“最常识性”的默认策略，作为除硬规则之外的初始策略。
2. 用户可导入自己训练好的策略，与默认策略或其他策略 PK。
3. 策略可安装、启用、停用、卸载；可配置参数；配置可回溯、可复现。
4. 不破坏既有约束：裁判唯一裁决、信息隔离、确定性、回退公平、回放可重演。

**非目标**

- 不规定具体策略算法；不改规则插件；不做策略市场。
- 不允许通过配置新增逻辑（改逻辑须发布新包版本）。

## 2. 核心原则

1. **硬规则归裁判**：策略只能在 `LegalActionSet` 内选择，输出必属于合法集合，违规在构造上不可能发生（声明式引擎）或由裁判拒绝（WASM 引擎）。
2. **包不可变、配置可变**：包内容寻址，永不修改；配置以追加式 revision 保存。
3. **开赛即冻结**：一盘内使用的包与配置 revision 固定，卸载/改配置不影响进行中的比赛。
4. **兜底与默认分离**：回退基线 AI 不可配置、不可卸载；默认策略可配置、可替换。
5. **数据优先**：默认策略为纯数据文件，由平台可信解释器执行，无需沙箱即可安全加载。

## 3. 对象模型

| 对象 | 可变性 | 作用 |
| --- | --- | --- |
| `StrategyPackage` | 不可变，内容寻址（sha256） | 策略逻辑、参数 schema、默认参数、预设 |
| `StrategyProfile` | 追加式 revision | 用户对某个包的参数配置 |
| `StrategyBinding` | 开赛冻结 | 一场比赛实际使用的 `{packageRef, profileRevisionId, paramsHash}` |
| `InstallRecord` | 可变 | 注册表条目：状态、角色、信任级别、来源、引用计数 |
| `Lease` | 比赛期间存在 | 比赛对包/配置的持有，阻止 purge |

### 3.1 引用类型

```text
PackageRef  { packageId, version, checksum }
ProfileRef  { profileId, revision }
StrategyRef { packageRef, profileRef? }        // 评估请求与 PK 使用
StrategyBinding { packageRef, profileRevisionId?, paramsHash, engineKind, interpreterVersion? }
```

未指定 `profileRef` 时使用包内 `config/default.json`，此时 `paramsHash` 由默认参数计算。

## 4. 角色与信任级别

### 4.1 角色（role）

| role | 可停用 | 可卸载 | 可配置 | 用途 |
| --- | --- | --- | --- | --- |
| `FALLBACK_BASELINE` | 否 | 否，永不 purge | 否 | 回退链（对应 CFG-26），版本哈希钉死 |
| `DEFAULT` | 是 | 是（可 factory-reset 恢复） | 是 | 系统默认 AI；PK 的默认对手 |
| `USER` | 是 | 是 | 是 | 用户导入或训练产出 |

出厂时 `FALLBACK_BASELINE` 与 `DEFAULT` 的策略内容可以相同，但为两条独立 `InstallRecord`；改 `DEFAULT` 的配置不得影响回退。

### 4.2 信任级别（trust）

| trust | 含义 | 允许用途 |
| --- | --- | --- |
| `PLATFORM_SIGNED` | 平台签名 | 全部 |
| `USER_SIGNED` | 用户签名，校验通过 | 练习、PK、评估、排名 |
| `UNSIGNED_LOCAL` | 无签名 | 仅本地练习与 PK，不得进入排名 |

`engine.kind = wasm` 的包，在 MVP-3 沙箱落地前仅允许 `PLATFORM_SIGNED`；`declarative` 包不受此限（无可执行代码）。

## 5. 包格式

### 5.1 目录结构（声明式包）

```text
package.gzpkg            // zip，条目按路径排序，规范化时间戳
├── manifest.json
├── policy.json
├── config/
│   ├── params.schema.json
│   ├── default.json
│   └── presets/*.json
├── metadata/training-history.json   // 可选
├── checksum
└── signature
```

WASM 包沿用 TDD 8.1 结构，`strategy.wasm` 在 `engine.kind=wasm` 时必需。

### 5.2 manifest 新增与调整字段

沿用 Strategy Interface Spec 12.2 全部字段，新增：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `manifestVersion` | string | 本规格为 `1.1` |
| `engine` | object | `{kind: declarative\|wasm, interpreter?, policyFile?, wasmFile?}` |
| `role` | enum | `DEFAULT` / `USER`（`FALLBACK_BASELINE` 仅平台内置） |
| `observationPreference` | enum | `FULL` / `DELTA`；声明式引擎固定 `FULL` |
| `parametersSchema` | path | 指向 `config/params.schema.json` |
| `presets` | path\[\] | 预设参数文件 |
| `featureCatalog` | string | 声明式包依赖的特征目录，如 `pig.features/1` |

约束：`engine.kind=declarative` 时 `strategy.wasm`、`stateSchemaVersion` 可省略；`interpreter` 版本须在 Runtime 支持范围内。

```json
{
  "manifestVersion": "1.1",
  "packageId": "builtin.pig.commonsense",
  "version": "1.0.0",
  "packageType": "PLAY_POLICY",
  "role": "DEFAULT",
  "engine": { "kind": "declarative", "interpreter": "pig.declarative/1", "policyFile": "policy.json" },
  "featureCatalog": "pig.features/1",
  "observationPreference": "FULL",
  "gameId": "pig",
  "ruleSetId": "pig.standard.v1",
  "ruleSetVersion": "1.0.0",
  "pluginApiVersionRange": ">=1.0.0 <2.0.0",
  "gameVersionRange": ">=1.0.0 <2.0.0",
  "strategyApiVersion": "1.0.0",
  "ruleBaseline": "v1.0",
  "ruleBaselineHash": "sha256:...",
  "parametersSchema": "config/params.schema.json",
  "presets": ["config/presets/conservative.json", "config/presets/aggressive.json"],
  "supportedPhases": ["LIGHTING", "PLAYING"],
  "dependencies": [],
  "license": { "type": "platform", "redistribute": false },
  "trainingDataPolicy": "allow_platform_training",
  "checksum": "sha256:...",
  "signature": { "keyId": "platform-1", "algorithm": "ed25519", "value": "..." }
}
```

### 5.3 checksum 与签名

沿用 Strategy Interface Spec 12.5。`checksum` 覆盖除 `checksum`、`signature` 外的全部文件，且**包含 `policy.json`、`config/*`**，因此预设与默认参数的改动同样改变包身份。

## 6. 声明式策略 `policy.json`

### 6.1 设计约束

| 约束 | 值 | 目的 |
| --- | --- | --- |
| 表达式形式 | JSON AST | 可静态校验、跨语言一致 |
| 控制流 | 无循环、无递归、无自定义函数 | 保证终止，开销可静态界定 |
| 表达式深度 | ≤ 8 | 防滥用 |
| 单文件节点总数 | ≤ 2048 | 防滥用 |
| 每阶段 filters / scoreTerms | ≤ 32 / ≤ 64 | 防滥用 |
| 数值 | 仅整数；输入特征值 ∈ int32，权重 ∈ \[-1,000,000, 1,000,000\]，累计用 int64 | 禁用浮点（SIS 9.3），避免溢出 |
| 特征来源 | 仅限特征目录，且仅由 `Observation` 计算 | 信息隔离 |
| 随机 | 仅允许决胜时使用 `decisionSeed`（`purpose=DECIDE`） | 确定性 |

### 6.2 文件结构

```text
PolicyFile
  schema: "pig.declarative-policy/1"
  featureCatalog: string
  phases: { <phaseName>: PhasePolicy }      // 键必须 ⊆ manifest.supportedPhases

PhasePolicy
  filters:    Filter[]       // 可选
  scoreTerms: ScoreTerm[]    // 可选
  select:     { by: "score", tie: "lowestCanonical" | "seeded" }

Filter     { id, note?, when: Expr, keep: Expr }
ScoreTerm  { id, note?, when?: Expr, score: Expr, weight: int | {param: name} }
```

- `when` 缺省视为恒真；`id` 在文件内唯一，供 `ruleToggles` 引用。
- `keep`、`score` 的上下文含“当前候选动作 `c`”，`when` 的上下文不含候选。

### 6.3 表达式

```text
Expr := { "const": int }
      | { "param": name }
      | { "feat": name, "args"?: Expr[] }
      | { "op": name, "args": Expr[] }

算术：add sub mul neg min max abs
比较：eq ne lt le gt ge        // 结果 1 或 0
逻辑：and or not               // 操作数非 0 视为真
集合：in                       // in(x, const...) 
```

- 布尔以 0/1 表示；`mul` 溢出视为校验期错误（静态区间分析不通过则拒绝安装）。
- 未知 `feat`/`op`/`param` 在安装校验时拒绝。

### 6.4 特征目录（`pig.features/1`，建议最小集）

特征目录由**拱猪插件**按规则基线定义并版本化，随 `pluginApiVersion` 兼容规则发布，不由策略包定义。下表为建议最小集合，具体语义以规则基线为准。

| 特征 | 作用域 | 说明 |
| --- | --- | --- |
| `card.suit` / `card.rank` | 候选 | 候选牌的花色、点数 |
| `card.penaltyValue` | 候选 | 该牌的计分价值（按计分规则，插件给出整数） |
| `option.isEmpty` / `option.size` | 候选（亮牌） | 亮牌组合是否为空、张数 |
| `hand.countInSuit(suit)` | 全局 | 本人该花色张数 |
| `hand.isVoidInLeadSuit` | 全局 | 无法跟牌 |
| `trick.isLeading` | 全局 | 本人领出 |
| `trick.position` | 全局 | 本墩出牌顺位 1\~4 |
| `trick.hasPenaltyOnTable` | 全局 | 本墩已出牌含计分牌 |
| `trick.currentWinningRank` | 全局 | 本墩当前最大点数 |
| `public.playedCountInSuit(suit)` | 全局 | 公开已出该花色张数 |
| `public.unplayedCountInSuit(suit)` | 全局 | 本人视角下尚未公开出现的张数（含他人手牌） |
| `score.myTeam` / `score.oppTeam` | 全局 | 公开分数 |

特征目录必须附测试向量（输入 `Observation` + 候选 → 期望值），纳入跨语言一致性测试。

### 6.5 求值语义（规范性）

```text
evaluate(phase, obs, legal, ctx):
  cands = legal.options                                   // 全部来自硬规则
  if len(cands) == 1: return cands[0]                     // R-49，仍记录审计
  for f in phase.filters (按文件顺序, 未被 ruleToggles 关闭):
      if eval(f.when, obs) != 0:
          kept = [c in cands where eval(f.keep, obs, c) != 0]
          if kept non-empty: cands = kept                 // 会筛空则跳过
  for c in cands:
      c.score = Σ weight × eval(t.score, obs, c)          // t: 启用且 when 为真的 scoreTerms
  best = {c : c.score == max}
  if len(best) == 1: return best[0]
  tie == lowestCanonical: 规范编码字节序最小者
  tie == seeded: 以 ctx.decisionSeed 对 best（按规范编码排序）取下标；
                 下标 = u64(seed[0:8]) mod len(best)
  // 无任何 scoreTerms 时全体平分，按 tie 规则决胜
```

要点：

1. 输出恒属于 `legal.options`，因此恒通过 `canonicalize(action) ∈ legalActions`。
2. 对 `tie=seeded`，`decisionSeed` 仅在 `purpose=DECIDE` 时存在；缺失时退化为 `lowestCanonical`，并在审计中标记。
3. 求值无副作用，同输入同输出，跨平台一致（仅整数）。

### 6.6 示例（节选，仅演示格式）

```json
{
  "schema": "pig.declarative-policy/1",
  "featureCatalog": "pig.features/1",
  "phases": {
    "LIGHTING": {
      "scoreTerms": [
        { "id": "L1", "when": { "op": "eq", "args": [ { "param": "lightMode" }, { "const": 0 } ] },
          "score": { "feat": "option.isEmpty" }, "weight": 1000 }
      ],
      "select": { "by": "score", "tie": "lowestCanonical" }
    },
    "PLAYING": {
      "filters": [
        { "id": "F1", "note": "墩上有计分牌时，尽量不拿",
          "when": { "feat": "trick.hasPenaltyOnTable" },
          "keep": { "op": "lt", "args": [ { "feat": "card.rank" }, { "feat": "trick.currentWinningRank" } ] } }
      ],
      "scoreTerms": [
        { "id": "T1", "note": "无法跟牌时优先垫计分牌",
          "when": { "feat": "hand.isVoidInLeadSuit" },
          "score": { "feat": "card.penaltyValue" }, "weight": { "param": "dumpPenaltyWeight" } },
        { "id": "T2", "note": "领出时偏向小牌",
          "when": { "feat": "trick.isLeading" },
          "score": { "op": "neg", "args": [ { "feat": "card.rank" } ] }, "weight": { "param": "leadLowWeight" } }
      ],
      "select": { "by": "score", "tie": "seeded" }
    }
  }
}
```

牌面语义（哪些牌计分、领出偏好）以规则基线与拱猪插件为准，上例只演示结构。

### 6.7 安装期静态校验

1. JSON Schema 通过；`schema`、`featureCatalog` 版本受支持。
2. 全部 `feat`、`op`、`param` 已知；`feat` 参数个数与类型匹配。
3. 深度、节点数、条目数不超限；`id` 唯一。
4. 区间分析：按特征值域与权重范围，累计分不溢出 int64。
5. `phases` 键 ⊆ `supportedPhases`；`LIGHTING`、`PLAYING` 缺失的阶段按 6.5 的“无 scoreTerms”规则处理（即取规范最小项）并给出警告。
6. 每个 `param` 引用都存在于 `params.schema.json`。

## 7. 参数与 Profile

### 7.1 `params.schema.json`

```json
{
  "schema": "gz.params-schema/1",
  "params": {
    "dumpPenaltyWeight": { "type": "int", "min": 0, "max": 1000, "default": 700, "label": "垫牌偏好" },
    "leadLowWeight":     { "type": "int", "min": 0, "max": 1000, "default": 300 },
    "lightMode":         { "type": "enum", "values": { "NEVER": 0, "SAFE_ONLY": 1 }, "default": "NEVER" }
  }
}
```

类型限 `int` / `bool` / `enum`（求值时均映射为整数）；不支持浮点与字符串，保证确定性。`config/default.json` 必须通过本 schema，预设同理。

### 7.2 Profile 结构

```json
{
  "profileId": "me.aggressive",
  "revision": 3,
  "packageRef": { "packageId": "builtin.pig.commonsense", "version": "1.0.0", "checksum": "sha256:..." },
  "parameters": { "dumpPenaltyWeight": 900, "lightMode": "SAFE_ONLY" },
  "ruleToggles": { "T2": false },
  "basePreset": "aggressive",
  "createdAt": "2026-12-04T10:00:00Z",
  "paramsHash": "sha256:..."
}
```

规则：

1. Profile 只能改**参数值**与**规则开关**；不得新增或修改规则逻辑。
2. 生效参数 = 包默认 ← `basePreset` ← `parameters` 逐层覆盖；缺省项取默认值。
3. 参数须通过 schema 校验（类型、范围）；未知参数拒绝。
4. 每次保存产生新 `revision`，旧 revision 不可改、不可删（直到无引用时 purge）。
5. `paramsHash = sha256(规范化JSON{ packageChecksum, effectiveParameters, effectiveToggles })`。其中 `effective*` 为合并后的完整值，使“省略默认值”与“显式写默认值”得到同一哈希。
6. Profile 绑定到具体 `packageRef`（含 checksum）。包升级后，旧 Profile 不自动迁移；通过 `profile migrate` 显式生成新 revision，并按 `parameterMigration` 说明处理被删除或改范围的参数。

## 8. 绑定、冻结与审计

### 8.1 开赛冻结

比赛创建时，`MatchScheduler` 把每个座位的 `StrategyRef` 解析成 `StrategyBinding` 并写入 `matchConfig`；此后不得变化（扩展 Strategy Interface Spec 4.3）。冻结项：`packageId`、`version`、`checksum`、`ruleBaselineHash`、`strategyApiVersion`、**`profileRevisionId`、`paramsHash`、`engineKind`、`interpreterVersion`**。

### 8.2 对既有结构的修改

| 结构 | 修改 |
| --- | --- |
| `VersionBinding`（TDD 4.5） | 新增 `strategyBindings: { seat → StrategyBinding }` |
| `DecisionRecord`（SIS 11.3） | 新增 `profileRevisionId`、`paramsHash`、`engineKind`、`interpreterVersion`；声明式引擎可选记录 `firedRuleIds`（仅审计，不回传策略） |
| `StrategyConfig.parameters`（SIS 5.1） | 内容为合并后的 `effectiveParameters`，另传 `effectiveToggles` |
| 评估请求（Training 5.4） | `strategyA/B` 改为 `StrategyRef` |
| 重演（Training 9.2） | 第 1 步增加校验 `paramsHash` 与记录一致；重演使用冻结的 effective 配置，不读取最新 Profile |

### 8.3 解释器版本

`interpreter`（如 `pig.declarative/1`）纳入 `runtimeVersion`。语义变更必须升主版本；旧版解释器须保留以重演历史记录（同基线 AI 的保留要求）。

## 9. 生命周期与卸载

### 9.1 状态

沿用 SIS 4.1 状态机，并补充语义：

```text
INSTALLED → VALIDATED → ENABLED ⇄ DISABLED → RETIRED（= 已卸载，内容保留）→ PURGED
                 └→ VALIDATION_FAILED
```

- `RETIRED` 对用户呈现为“已卸载”：不可选择、不可用于新比赛，保留内容供回放。
- `PURGED` 为新增终态：物理删除内容，仅限引用计数为 0。

### 9.2 操作语义

| 操作 | 前置状态 | 效果 | 限制 |
| --- | --- | --- | --- |
| `install` | — | 解包到 `store/`，进入 `INSTALLED`，自动触发校验 | 同 `packageId+version` 已存在且 checksum 不同则拒绝 |
| `enable` | `VALIDATED` / `DISABLED` | 进入可选列表 | `UNSIGNED_LOCAL` 的 wasm 包拒绝 |
| `disable` | `ENABLED` | 从可选列表移除，不能用于新比赛 | 进行中的比赛持租约，**到盘终生效** |
| `uninstall` | 任意非终态 | 进入 `RETIRED` | 被排名赛引用则拒绝；`FALLBACK_BASELINE` 拒绝 |
| `purge` | `RETIRED` | 删除内容与全部 Profile revision | 引用计数须为 0（无比赛、回放、排名、版本池、Profile 引用）；`FALLBACK_BASELINE` 永不可 purge |
| `default set` | `ENABLED` | 指定某 `gameId+ruleSetId` 的默认策略与 Profile | 目标须为 `ENABLED` |
| `factory-reset` | — | 恢复出厂 `DEFAULT` 包与默认 Profile | 不触及 `USER` 策略与 `FALLBACK_BASELINE` |

### 9.3 默认策略的兜底

- 任意时刻每个 `gameId+ruleSetId` 必须存在可用的默认策略；用户停用或卸载 `DEFAULT` 时，系统自动指向出厂 `builtin.pig.commonsense` 的出厂版本，或要求用户先指定新的默认。
- 座位未显式绑定策略时使用默认策略；默认策略失败时仍走 `FALLBACK_BASELINE` 回退链。

### 9.4 租约与引用计数

- 比赛创建成功即对其全部 `StrategyBinding` 取租约，盘终或中止时释放。
- 引用计数 = 租约数 + 已完成比赛/回放/评估报告对其的引用 + 版本池成员 + 子 Profile。
- `RETIRED` 的包不得被版本池抽取用于新对局（与 Training 3.6 一致）。

## 10. 注册表与存储

### 10.1 目录

```text
strategies/
├── store/sha256-<checksum>/      // 不可变包内容
├── profiles/<profileId>/rev-0001.json
└── registry                       // InstallRecord、默认指定、租约（SQLite 或经 StrategyRepository 抽象的存储）
```

### 10.2 InstallRecord

```text
InstallRecord
  packageId, version, checksum
  state: INSTALLED | VALIDATED | ENABLED | DISABLED | RETIRED | PURGED | VALIDATION_FAILED
  role: DEFAULT | USER | FALLBACK_BASELINE
  trust: PLATFORM_SIGNED | USER_SIGNED | UNSIGNED_LOCAL
  engineKind: declarative | wasm
  source: { origin: BUILTIN | IMPORTED | TRAINED, importedAt, trainingJobId? }
  validationReport: { checkedAt, items[], ok }
  refCount: int
  installedBy, installedAt, stateChangedAt, stateChangeReason
```

状态转换写入策略审计日志（SIS 4.4），与对局事件日志分库。

### 10.3 一致性

- 解包先写临时目录，校验通过后原子改名入 `store/`；失败不留残留。
- `registry` 与 `store/` 以 `checksum` 为唯一连接键；启动时做一致性扫描，孤儿目录标记待清理。

## 11. 用户接口（CLI/API 同构）

```text
strategy install <file.gzpkg> [--trust local]
strategy validate <file.gzpkg>              # 本地预检，不安装
strategy list [--state ...] [--role ...]
strategy enable | disable | uninstall <id@ver>
strategy purge <id@ver>
strategy default set <id@ver> [--profile <id>]
strategy factory-reset
strategy profile create <id> --package <id@ver> [--preset <name>]
strategy profile set <id> key=value ...     # 产生新 revision
strategy profile diff <id> <revA> <revB>
strategy profile migrate <id> --to <id@ver>
strategy export <id@ver> [--profile <id>@<rev>] -o <file>
pk run --a <ref> --b <ref> [--pairs N] [--dataset <id>] [--mode TEAM_MATCH]
```

`<ref>` 格式：`packageId@version[#profileId@rev]`；缺省版本取已启用的最高版本。

## 12. PK 流程

```text
1. 解析 A、B 的 StrategyRef → 校验状态为 ENABLED 且 trust 满足数据集要求
2. 生成 MatchSetup { mode: TEAM_MATCH, A→南北, B→东西, pairs: N, dataset }
3. MatchScheduler 为每个 pair 生成同一 seedSet，两场换位；每场开赛前冻结 StrategyBinding 并取租约
4. Runtime 为每座位建独立实例（声明式：独立解释器上下文；wasm：独立 Instance/Memory）
5. 裁判对局，写事件日志；DecisionRecord 含 paramsHash
6. EvaluationEngine 输出 ΔA、置信区间、回退率；报告记录双方完整 StrategyBinding
7. 对局结束释放租约
```

- **休闲 PK**：数据集为 `TRAIN` 类，`UNSIGNED_LOCAL` 允许，结果不入排名。
- **评估赛/排名赛**：沿用 Training 规范的数据集与防探测要求，trust 须 ≥ `USER_SIGNED`。
- **调参对比**：A、B 引用同一包的不同 Profile revision，即可直接比较“调参前后”。
- 默认对手：未指定 B 时取 `DEFAULT` 策略与其默认 Profile。

## 13. 对其他规格的待修订项

| 来源 | 问题 | 建议 |
| --- | --- | --- |
| SIS 8.1 vs 10.4 | 例子称 `{}` 非法，而亮牌失败回退“不亮” | 回退取 `lightingOptions` 中规范编码最小项；仅当空集合法时才等价于“不亮”。需插件规格明确空集是否合法 |
| SIS 8.2 vs 8.4 | `GameAction` 无 `requestId`，却要求策略输出附带 | `requestId` 由 Runtime 分配，不由策略生成 |
| SIS 4.3 | 固定项不含参数 | 按 8.1 补充 |
| SIS 12.2 / TDD 8.1 | 强制 `strategy.wasm` | 按 5.2 引入 `engine.kind` |
| TDD CFG-26 | 兜底与默认混用 | 按 4.1 拆分角色 |
| Training 3.7 | 引用《Strategy Package Specification》 | 改指向本规格，或将本规格并入该文档 |
| 索引 | `roundIndex` 1\~5 与 `seedSet[0]` 并存 | 注明 `seedSet[k]` 对应第 `k+1` 局 |

## 14. 验收（SPK-xx）

| 编号 | 内容 | 对应 |
| --- | --- | --- |
| SPK-01 | 声明式包通过静态校验；含未知 `feat`/`op`/`param`、超深度、超节点、区间溢出的包被拒绝 | PLAT-30 |
| SPK-02 | 声明式策略输出恒属于 `legalActions`（随机状态属性测试，含亮牌阶段） | PLAT-01/11 |
| SPK-03 | 同输入跨平台输出一致；特征目录测试向量一致 | PLAT-25/29 |
| SPK-04 | filter 会筛空时被跳过；唯一合法动作直接返回 | R-49 |
| SPK-05 | `tie=seeded` 仅使用 `DECIDE` 种子；缺失时退化且审计标记 | PLAT-16 |
| SPK-06 | Profile 参数越界、未知参数被拒；合并后默认值与显式默认值哈希相同 | — |
| SPK-07 | 改 Profile 产生新 revision，旧 revision 不变 | — |
| SPK-08 | 开赛后改 Profile、停用、卸载不影响进行中的比赛 | PLAT-05 |
| SPK-09 | 重演使用冻结配置，`paramsHash` 不一致则失败 | PLAT-13/28 |
| SPK-10 | 被租约、排名、回放引用的包 purge 被拒；引用清零后可 purge | — |
| SPK-11 | `FALLBACK_BASELINE` 不可停用、卸载、配置、purge | PLAT-18 |
| SPK-12 | 卸载 `DEFAULT` 后系统仍有可用默认策略；`factory-reset` 可恢复 | — |
| SPK-13 | `UNSIGNED_LOCAL` 包不得进入排名赛；wasm 包在沙箱未就绪时被拒 | PLAT-07/20 |
| SPK-14 | 安装中断或校验失败不留残留，`registry` 与 `store/` 一致 | — |
| SPK-15 | 同包不同 Profile 的 PK 报告同时记录双方 `StrategyBinding` | PLAT-15 |
| SPK-16 | 训练引擎产出的声明式包（调优权重）可直接安装并 PK | Training 3.7 |

**测试层次**：单元（解释器、表达式、校验器、合并与哈希）；集成（安装→配置→PK→回放全链路）；对抗（畸形 JSON、恶意大文件、zip 路径穿越、权重溢出、并发卸载与开赛竞争）。

## 15. 错误码

| 错误码 | 含义 |
| --- | --- |
| `PKG_INVALID_MANIFEST` | manifest 不合规 |
| `PKG_CHECKSUM_MISMATCH` | 校验和不匹配 |
| `PKG_SIGNATURE_INVALID` | 签名无效 |
| `PKG_POLICY_INVALID` | `policy.json` 静态校验失败（附位置） |
| `PKG_UNKNOWN_FEATURE` | 未知特征/算子/参数 |
| `PKG_LIMIT_EXCEEDED` | 深度、节点数或条目数超限 |
| `PKG_RANGE_OVERFLOW` | 区间分析可能溢出 |
| `PKG_UNSAFE_ARCHIVE` | 压缩包含路径穿越或异常条目 |
| `PROFILE_INVALID_PARAM` | 参数越界或类型错误 |
| `PROFILE_UNKNOWN_PARAM` | 未知参数 |
| `PROFILE_PACKAGE_MISMATCH` | Profile 与包 checksum 不匹配 |
| `STRATEGY_IN_USE` | 被租约或引用阻止操作 |
| `STRATEGY_PROTECTED` | 对 `FALLBACK_BASELINE` 的受限操作 |
| `TRUST_INSUFFICIENT` | 信任级别不满足用途 |
| `NO_DEFAULT_STRATEGY` | 无可用默认策略 |

对策略侧返回的错误仍遵守 SIS 8.5 脱敏要求；本章错误仅用于管理面（安装、配置、卸载），不进入对局内的策略通道。

## 16. 实施顺序

| 阶段 | 内容 |
| --- | --- |
| MVP-1 | 特征目录 `pig.features/1`；声明式解释器；`builtin.pig.commonsense` 默认包；AI vs AI 对局 |
| MVP-2 | `paramsHash` 进入 `DecisionRecord` 与 `VersionBinding`；registry、store、Profile |
| MVP-3 | install/enable/disable/uninstall/purge、租约与引用计数；wasm 引擎接入同一注册表 |
| MVP-4 | 训练引擎产出声明式包（调优权重） |
| MVP-5 | `pk run` 接入评估引擎；调参对比报告 |

## 17. 待确认问题

1. **是否允许用户直接编辑 `policy.json` 逻辑？** 本草稿只允许调参，改逻辑须另存为新包版本。
2. **用户训练策略是否必须为声明式？** 若需支持神经网络等任意算法，MVP-3 之前无法加载（沙箱未就绪）。
3. **`FALLBACK_BASELINE` 与 `DEFAULT` 内容相同但相互独立**，是否接受？
4. 拱猪插件是否允许空亮牌组合出现在 `lightingOptions` 中？（影响 6.4 的 `option.isEmpty` 与第 13 章第一项。）
5. 特征目录最小集合需由规则基线负责人确认每个特征的精确定义。
