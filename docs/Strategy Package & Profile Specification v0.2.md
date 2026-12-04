# Strategy Package & Profile Specification v0.2（评审修订稿）

> **性质**：下游规格，补充《Strategy Interface Specification v1.0-r1》（下称 SIS）与 TDD v1.1-r1 中未覆盖的部分：默认策略、声明式策略格式、策略配置（Profile）、卸载语义、PK 绑定、内容级引用计数。  
> **权威顺序**：`R-xx` > 合法出牌集合 > 规则基线 > TDD v1.1 > SIS > Game Plugin Specification > Training & Evaluation Specification > 本规格。冲突时以前者为准；本规格与上游的差异及同步状态统一记录在第 13 章。  
> **适用范围**：拱猪 MVP（`gameId=pig`）。多游戏仅预留字段。  
> **状态**：v0.2 评审修订稿。已按 SIS v1.0-r1、TDD v1.1-r1、Game Plugin Specification v1.0-r1、Training & Evaluation Specification v1.0-r1 对齐；剩余待确认问题见第 17 章。

**修订记录**

| 版本 | 主要变更 |
|---|---|
| v0.1 | 初版草稿。 |
| v0.2（评审修订） | ① 按上游 r1 文档重对齐，删除已落实的旧修订项；② 统一 `StrategyRef`/`ProfileRef`/`StrategyBinding`/`DecisionRecord` 共享 schema；③ 引入 `ContentRecord` 与内容级引用计数，修复共享 checksum 与 purge/Profile 死结；④ 拆分 `role` 与默认指针，增加命名空间与信任边界；⑤ 扩充并精确定义 `pig.features/1` 特征；⑥ 明确声明式 `FULL` 为紧凑快照并给出预算；⑦ 参数 schema 改用 JSON Schema 2020-12 子集，明确 `paramsHash` 规范化；⑧ 补齐并发、租约恢复、归档、签名与验收项。 |

---

## 1. 目标与非目标

**目标**

1. 系统出厂带一份“最常识性”的默认策略，作为除硬规则之外的初始策略。
2. 用户可导入自己训练好的策略，与默认策略或其他策略 PK。
3. 策略可安装、启用、停用、卸载；可配置参数；配置可回溯、可复现。
4. 不破坏既有约束：裁判唯一裁决、信息隔离、确定性、回退公平、回放可重演。
5. 所有跨规格对象使用第 3.2 节的共享 schema；所有可变状态通过 registry 事务维护。

**非目标**

- 不规定具体策略算法；不改规则插件；不做策略市场。
- 不允许通过配置新增逻辑（改逻辑须发布新包版本）。
- 不在本规格内定义 WASM 沙箱、排名算法或评估统计；分别见 SIS/TDD 与 Training 规范。

---

## 2. 核心原则

1. **硬规则归裁判**：策略只能在 `LegalActionSet` 内选择，输出必属于合法集合。声明式引擎在解释器正确实现的前提下构造上不可能越界；WASM 引擎由裁判拒绝。
2. **包不可变、配置可变**：包内容寻址，永不修改；配置以追加式 revision 保存。
3. **开赛即冻结**：一盘内使用的包与配置 revision 固定，卸载/改配置不影响进行中的比赛。
4. **兜底与默认分离**：回退基线 AI 不可配置、不可卸载；默认策略可配置、可替换。
5. **数据优先**：默认策略为纯数据文件，由平台可信解释器执行，无需沙箱即可安全加载。
6. **内容级引用计数**：`store/` 按 checksum 去重；引用计数按内容而非单条安装记录计算，防止共享内容被误删。
7. **契约优先**：跨规格对象只保留一套规范 schema；上游已有的定义不重复、不另造别名。

---

## 3. 对象模型与共享 schema

### 3.1 对象模型

| 对象 | 可变性 | 作用 |
| --- | --- | --- |
| `StrategyPackage` | 不可变，内容寻址（sha256） | 策略逻辑、参数 schema、默认参数、预设 |
| `StrategyProfile` | 追加式 revision | 用户对某个包的参数配置 |
| `StrategyBinding` | 开赛冻结 | 一场比赛实际使用的包、配置哈希与解释器版本 |
| `InstallRecord` | 可变 | 注册表条目：状态、角色、信任级别、来源 |
| `ContentRecord` | 可变引用计数 | 按 checksum 去重的包内容；保护共享内容 |
| `Lease` | 比赛期间存在 | 比赛对包/配置的持有，阻止 purge |
| `DefaultPointer` | 可变 | `gameId+ruleSetId` 当前默认策略与 Profile |

### 3.2 共享 schema（规范性）

以下 JSON 形状为跨规格唯一规范。实现不得同时维护两套字段语义。

```text
PackageRef {
  packageId: string,
  version: string,                 // semver
  checksum: string                 // "sha256:<hex>"
}

ProfileRef {
  profileId: string,               // ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$
  revision: int                    // >= 1
}

profileRevisionId = "<profileId>@<revision>"

StrategyRef {
  packageId: string,
  version: string,
  checksum?: string,               // 请求简写可省略，由 registry 补全；冻结的绑定中必填
  profileRevisionId?: string       // "<profileId>@<revision>"
}

StrategyBinding {
  packageId: string,
  version: string,
  checksum: string,
  profileRevisionId?: string,
  paramsHash: string,
  engineKind: "DECLARATIVE" | "WASM",
  interpreterApiVersion?: string,  // 如 "pig.declarative/1"
  interpreterVersion?: string      // 精确 build，如 "1.0.3"
}

DefaultPointer {
  gameId: string,
  ruleSetId: string,
  packageId: string,
  version: string,
  checksum: string,
  profileRevisionId?: string
}
```

**兼容规则**

1. Training 5.4 的 `StrategyRef { packageId, version, profileRevisionId? }` 视为本规格 `StrategyRef` 的**简写**：解析时由 registry 补全 `checksum`；若请求显式给出 `checksum` 且与 registry 不一致，拒绝。
2. `StrategyBinding` 使用大写 `engineKind`，与 SIS 11.3 一致；manifest 的 `engine.kind` 使用小写 `declarative|wasm`，两者映射固定。
3. `profileRevisionId` 是 `profileId@revision` 的规范化字符串；`profileId` 禁止包含 `@`。
4. `interpreterVersion` 记录精确 build；`interpreterApiVersion` 记录 manifest 声明的主版本。旧 build 必须保留以重演历史记录。

### 3.3 `paramsHash` 规范化（规范性）

`paramsHash` 由 registry 在保存 Profile 或创建绑定时计算并写入；客户端可提交期望值用于比对，但以 registry 计算值为准。

```text
effectiveParameters = 按 params.schema.json 解析后的完整参数值
effectiveToggles    = policy.json 中全部 rule id 的布尔值；缺省为 true
canonicalJSON       = UTF-8、键按 Unicode 码点排序、无空白、仅整数/布尔/字符串、
                      禁止浮点、NaN、Infinity、重复键
paramsHash          = "sha256:" + hex(SHA256(canonicalJSON({
                        packageChecksum,
                        effectiveParameters,
                        effectiveToggles
                      })))
```

规则：

1. enum 参数在 `effectiveParameters` 中存为**整数**；UI 标签不参与哈希。
2. bool 参数存为 JSON `true/false`；求值时映射为 1/0。
3. 缺省值必须补全后再哈希，使“省略默认值”与“显式写默认值”得到同一哈希。
4. `effectiveToggles` 必须包含 policy.json 中所有规则 id；未知 toggle 拒绝。
5. 未指定 Profile 时，使用包内 `config/default.json` 计算同一 `paramsHash`。
6. 跨语言实现必须通过第 14 章 golden vectors。

---

## 4. 角色、信任与默认指针

### 4.1 角色（role）

`role` 是**保护/来源类别**，由 registry 根据信任级别、命名空间和安装来源分配，不直接信任 manifest 的自述。manifest 中的 `role` 只是请求值。

| role | 可停用 | 可卸载 | 可配置 | 用途 |
| --- | --- | --- | --- | --- |
| `FALLBACK_BASELINE` | 否 | 否，永不 purge | 否 | 回退链（CFG-26），版本哈希钉死 |
| `DEFAULT` | 是 | 是（可 factory-reset 恢复） | 是 | 出厂默认 AI；PK 的默认对手 |
| `USER` | 是 | 是 | 是 | 用户导入或训练产出 |

- 出厂时 `FALLBACK_BASELINE` 与 `DEFAULT` 内容可以相同，但为两条独立 `InstallRecord`；改 `DEFAULT` 的配置不得影响回退。
- 用户包即使被设为默认，role 仍为 `USER`；默认与否由 `DefaultPointer` 决定，不改变保护类别。
- `FALLBACK_BASELINE` 只能由平台内置安装；用户包请求该 role 一律拒绝。
- `builtin.*` 命名空间保留给 `PLATFORM_SIGNED` 平台包；用户包使用该前缀拒绝安装（`PACKAGE_NAMESPACE_RESERVED`）。

### 4.2 信任级别（trust）

| trust | 含义 | 允许用途 |
| --- | --- | --- |
| `PLATFORM_SIGNED` | 平台密钥签名 | 全部 |
| `USER_SIGNED` | 用户密钥签名，且公钥已注册到该用户 | 练习、PK、评估、排名 |
| `UNSIGNED_LOCAL` | 无签名 | 仅本地练习与 PK，不得进入排名 |

- `USER_SIGNED` 的“校验通过”指签名与**已注册公钥**匹配，而不只是包内自洽。MVP 本地版可用本地密钥注册表；平台版必须绑定账号。排名赛仍须平台复评/重演，签名本身不构成防作弊保证。
- `engine.kind=wasm` 的包，在 MVP-3 沙箱落地前仅允许 `PLATFORM_SIGNED` 的内置/已审计包；用户 wasm 包不得通过“平台签名”绕过沙箱。
- `declarative` 包不含可执行代码，`UNSIGNED_LOCAL` 可用于本地练习与 PK。

### 4.3 默认指针与兜底

- 任意时刻每个 `gameId+ruleSetId` 必须存在一个 `DefaultPointer`。
- `default set` 可指向任意 `ENABLED` 且 `role != FALLBACK_BASELINE` 的包；只修改指针，不修改包的 role。
- 指针目标被 `disable`、`uninstall` 或 `purge` 时，registry 在同一事务内原子回退到出厂 `DEFAULT`；若出厂默认也不可用，先尝试从 `factory/` 重新导入；种子缺失才返回 `NO_DEFAULT_STRATEGY`。
- `factory-reset` 只重置 `DefaultPointer` 与出厂 `DEFAULT` 的 Profile，不触及 `USER` 策略与 `FALLBACK_BASELINE`。
- 出厂 `DEFAULT` 内容保存在只读 `factory/` 种子区；即使 `DEFAULT` 安装记录被 `RETIRED`/`PURGED`，`factory-reset` 仍可从种子重新导入。

---

## 5. 包格式

### 5.1 目录结构

```text
package.gzpkg            // zip
├── manifest.json
├── policy.json                         // declarative 必需
├── strategy.wasm                       // wasm 必需
├── config/
│   ├── params.schema.json              // declarative 必需
│   ├── default.json
│   └── presets/*.json
├── metadata/training-history.json      // 可选
├── checksum                            // 可选冗余副本
└── signature                           // 可选冗余副本
```

- `manifest.json` 中的 `checksum`/`signature` 是**权威值**；`checksum`/`signature` 文件若存在，必须与 manifest 完全一致，否则拒绝安装。冗余文件本身不参与 checksum。
- `metadata/training-history.json` 仅用于展示与审计，不得包含对手隐藏信息、数据集种子、排名集内容或未脱敏的对局记录；其内容仍计入 checksum。导入界面默认不展示该文件。
- WASM 包沿用 TDD 8.1 结构；`strategy.wasm` 在 `engine.kind=wasm` 时必需。

### 5.2 manifest 字段

沿用 SIS 12.2 全部字段，并明确以下字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `manifestVersion` | string | 本规格为 `1.1`；`1.0` 仅兼容旧 wasm 包 |
| `engine` | object | `{kind: declarative\|wasm, interpreter?, policyFile?, wasmFile?}` |
| `role` | enum | `DEFAULT` / `USER`；`FALLBACK_BASELINE` 仅平台内置。registry 校验后才生效 |
| `trust` | enum | `PLATFORM_SIGNED` / `USER_SIGNED` / `UNSIGNED_LOCAL`；由 registry 按签名与密钥注册状态确定 |
| `observationPreference` | enum | 可选，仅作导入期提示；运行时以 `initialize` 声明为准。声明式引擎固定 `FULL`（语义见 6.5） |
| `parametersSchema` | path / object | 声明式包必须为包内路径（推荐 `config/params.schema.json`）；wasm 包可为内联对象 |
| `presets` | object | `{presetName: path}`；presetName 唯一，禁止路径分隔符 |
| `featureCatalog` | string | 声明式包依赖的特征目录，如 `pig.features/1` |
| `packageType` | enum | MVP 使用 `LIGHT_POLICY` / `PLAY_POLICY`；SIS 另预留 `SIGNAL_PACK` / `EXPLAIN_POLICY`。`PLAY_POLICY` 可同时声明 `LIGHTING` 与 `PLAYING`，以 `supportedPhases` 为准 |

约束：

- `engine.kind=declarative` 时 `strategy.wasm`、`stateSchemaVersion` 可省略；`interpreter` 主版本须在 Runtime 支持范围内。
- manifest 的 `observationPreference` 不覆盖 ABI 的 `initialize` 声明；若两者冲突，以 `initialize` 为准，声明式包忽略该字段并强制 `FULL`。
- `supportedPhases` 与 `policy.json.phases` 的键必须**完全相等**；不一致拒绝安装，不做“仅警告”。
- `presets` 中每个文件必须通过 `params.schema.json` 校验，且 presetName 唯一。

示例：

```json
{
  "manifestVersion": "1.1",
  "packageId": "builtin.pig.commonsense",
  "version": "1.0.0",
  "packageType": "PLAY_POLICY",
  "role": "DEFAULT",
  "trust": "PLATFORM_SIGNED",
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
  "presets": {
    "conservative": "config/presets/conservative.json",
    "aggressive": "config/presets/aggressive.json"
  },
  "supportedPhases": ["LIGHTING", "PLAYING"],
  "dependencies": [],
  "license": { "type": "platform", "redistribute": false },
  "trainingDataPolicy": "allow_platform_training",
  "checksum": "sha256:...",
  "signature": { "keyId": "platform-1", "algorithm": "ed25519", "value": "..." }
}
```

### 5.3 checksum 与签名

**包内容哈希**按逻辑文件映射计算，不按 zip 字节计算，以保证不同压缩工具得到同一身份：

```text
files = 除 checksum/signature 冗余文件外的全部文件；
        其中 manifest.json 先移除 checksum、signature 字段。
fileMap = [{ path, size, sha256(content) }]，按 path 的 UTF-8 字节序排序。
packageChecksum = "sha256:" + hex(SHA256(canonicalJSON(fileMap)))
manifest.checksum 必须等于 packageChecksum。
```

**签名**：

```text
manifestDigest = SHA256(canonicalJSON(manifest 移除 signature 字段))
signature.value = ed25519_sign(privateKey, packageChecksum + ":" + manifestDigest)
```

验证顺序：zip 安全解包 → manifest schema → `packageChecksum` → `manifest.checksum` → 冗余副本一致性 → 签名 → 依赖/版本/规则基线 → 声明式静态校验或 wasm 冒烟。

**归档约束**（拒绝时返回 `PKG_UNSAFE_ARCHIVE` 或 `ARCHIVE_LIMIT_EXCEEDED`）：

- 仅接受 zip；禁止加密条目、符号链接、硬链接、绝对路径、`..` 路径、NUL 字节、重复路径。
- 路径必须为 UTF-8；大小写不敏感文件系统上的冲突视为重复路径。
- 条目数 ≤ 1024；单文件解压后 ≤ 64 MiB；总解压后 ≤ 128 MiB；压缩比 ≤ 100:1。
- 打包时条目按路径排序、时间戳固定为 1980-01-01、不写额外字段；便于复现，但身份以 `fileMap` 为准。

### 5.4 包身份与命名空间

- `packageId` 必须匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`；`builtin.*` 保留给平台签名包。
- `packageId + version` 全局唯一；同一 `packageId+version` 若 checksum 不同，拒绝安装。
- 相同 checksum 的包内容只存一份，由 `ContentRecord` 管理引用。
- `PURGED` 后重新安装同一 `packageId+version` 视为新 `InstallRecord`；内容可从原包重新导入。
- `builtin.*` 仅允许 `PLATFORM_SIGNED`；`FALLBACK_BASELINE` 仅允许平台内置来源。

## 6. 声明式策略 `policy.json`

### 6.1 设计约束

| 约束 | 值 | 目的 |
| --- | --- | --- |
| 表达式形式 | JSON AST | 可静态校验、跨语言一致 |
| 控制流 | 无循环、无递归、无自定义函数 | 保证终止，开销可静态界定 |
| 表达式深度 | ≤ 8 | 防滥用 |
| 单文件表达式节点总数 | ≤ 2048 | 防滥用；节点按每个 `Expr` 对象计数 |
| 每阶段 filters / scoreTerms | ≤ 32 / ≤ 64 | 防滥用 |
| 数值 | 仅整数；特征值 ∈ int32；权重 ∈ `[-1,000,000, 1,000,000]`；累计用 int64 | 禁用浮点（SIS 9.3），避免溢出 |
| 特征来源 | 仅限特征目录，且仅由 `Observation` 计算 | 信息隔离 |
| 随机 | 仅允许决胜时使用 `decisionSeed`（`purpose=DECIDE`） | 确定性 |
| 输入规模 | 单次 `decide` ≤ `CFG-15`（1 MiB） | 声明式 `FULL` 必须是紧凑快照，见 6.5 |

### 6.2 文件结构

```text
PolicyFile
  schema: "pig.declarative-policy/1"
  featureCatalog: string
  phases: { <phaseName>: PhasePolicy }      // 键必须与 manifest.supportedPhases 完全相等

PhasePolicy
  filters:    Filter[]       // 可选
  scoreTerms: ScoreTerm[]    // 可选
  select:     { by: "score", tie: "lowestCanonical" | "seeded" | "emptyFirst" }

Filter     { id, note?, when: Expr, keep: Expr }
ScoreTerm  { id, note?, when?: Expr, score: Expr, weight: int | {param: name} }
```

- `when` 缺省视为恒真；`id` 在文件内唯一，供 `ruleToggles` 引用。
- `keep`、`score` 的上下文含“当前候选动作 `c`”，`when` 的上下文不含候选。
- `emptyFirst` 仅允许用于 `LIGHTING`：若空集动作在最高分集合中，优先选空集；否则按 `lowestCanonical`。
- `LIGHTING` 阶段必须满足以下之一，否则安装期拒绝（防止默认策略意外亮牌）：
  1. `tie = "emptyFirst"`；或
  2. 存在至少一个启用的 `scoreTerm`，其 `score` 引用 `option.isEmpty` 且权重为正。
- `phases` 与 `manifest.supportedPhases` 必须完全相等；缺阶段不再“仅警告”。

### 6.3 表达式

```text
Expr := { "const": int }
      | { "param": name }
      | { "feat": name, "args"?: Expr[] }
      | { "op": name, "args": Expr[] }

算术：add sub mul neg min max abs
比较：eq ne lt le gt ge        // 结果 1 或 0
逻辑：and or not               // 操作数非 0 视为真；急切求值，不短路
集合：in                       // in(x, e1, e2, ...)，至少 2 个参数
```

语义与边界：

1. 布尔以 0/1 表示；`and`/`or` 对所有参数求值后返回 0/1，避免“短路与否”造成实现差异。
2. `min`/`max` 至少 1 个参数；`abs(INT64_MIN)` 为校验期错误。
3. `mul` 的溢出必须在安装期通过区间分析证明不会发生；不能证明则拒绝（`PKG_RANGE_OVERFLOW`）。运行时若仍溢出，视为解释器缺陷并拒绝该决策。
4. `in` 对每个参数求值后比较；参数类型必须为整数；空参数列表拒绝。
5. 未知 `feat`/`op`/`param`、特征参数个数/类型不匹配，安装校验时拒绝。
6. 节点计数：每个 `const`/`param`/`feat`/`op` 对象计 1 个节点；`args` 递归计数。

### 6.4 特征目录（`pig.features/1`）

特征目录由拱猪插件按规则基线定义并版本化，Plugin Specification 14.7 为权威定义。本表是 v1 的**最低要求集合**；本规格与 Plugin 14.7 必须同步，不得只改一处。

| 特征 | 作用域 | 值域 | 说明 |
| --- | --- | --- | --- |
| `card.suit` | 单张候选 | 0..3 | 候选牌花色 |
| `card.rank` | 单张候选 | 2..14 | 候选牌点数；2..10、J=11、Q=12、K=13、A=14 |
| `card.isLeadSuit` | 单张候选 | 0/1 | 候选牌是否属于本墩领出花色 |
| `card.isKeyCard` | 单张候选 | 0/1 | 是否猪/羊/变/红四张关键牌之一 |
| `card.basePenaltyValue` | 单张候选 | -100..100 | 按 R-50 基础计分表的值，不含亮牌/翻倍/变压器修正 |
| `card.penaltyValue` | 单张候选 | -800..400 | 当前公开状态下，若当前行动者收下该牌，对其团队小分的边际贡献；供垫牌/避牌偏好使用 |
| `option.isEmpty` | 亮牌组合 | 0/1 | 空集即“不亮” |
| `option.size` | 亮牌组合 | 0..4 | 组合张数 |
| `option.containsKeyCard(type)` | 亮牌组合 | 0/1 | type：0=猪♠Q，1=羊♦J，2=变♣10，3=红♥A |
| `option.containsCard(cardId)` | 亮牌组合 | 0/1 | 组合是否含指定牌 |
| `option.penaltyValue` | 亮牌组合 | -800..400 | 亮出该组合按 R-53/R-37 产生的公开计分修正；正数有利 |
| `hand.countInSuit(suit)` | 全局 | 0..13 | 本人该花色张数 |
| `hand.isVoidInSuit(suit)` | 全局 | 0/1 | 本人该花色为空 |
| `hand.isVoidInLeadSuit` | 全局 | 0/1 | 本人无领出花色 |
| `hand.count` | 全局 | 0..13 | 本人剩余手牌数 |
| `hand.penaltyCount` | 全局 | 0..13 | 本人手牌中计分牌张数 |
| `trick.isLeading` | 全局 | 0/1 | 本人领出 |
| `trick.position` | 全局 | 1..4 | 本墩出牌顺位 |
| `trick.leadSuit` | 全局 | -1..3 | 本墩领出花色；未领出为 -1 |
| `trick.hasPenaltyOnTable` | 全局 | 0/1 | 本墩已出牌含计分牌 |
| `trick.penaltyValueOnTable` | 全局 | -800..400 | 本墩已出计分牌按当前状态的价值合计 |
| `trick.currentWinningRank` | 全局 | 0..14 | 本墩当前最大点数；无出牌为 0 |
| `trick.currentWinningSeat` | 全局 | -1..3 | 当前赢墩座位；无出牌为 -1 |
| `trick.currentWinningTeam` | 全局 | -1..1 | 当前赢墩队伍；无出牌为 -1 |
| `trick.isPartnerWinning` | 全局 | 0/1 | 当前赢墩者是否为搭档；无赢家为 0 |
| `public.playedCountInSuit(suit)` | 全局 | 0..13 | 已公开出现该花色张数 |
| `public.unplayedCountInSuit(suit)` | 全局 | 0..13 | 本人视角下尚未公开出现的张数（含他人手牌） |
| `public.isCardPlayed(cardId)` | 全局 | 0/1 | 指定牌是否已公开打出 |
| `public.redDoubled` | 全局 | 0/1 | 红桃是否已翻倍（R-37） |
| `public.firstLedSuitStatus(suit)` | 全局 | 0..2 | 0=NOT_LED，1=LED_NO_RESTRICTION，2=LED_WITH_RESTRICTION（R-28） |
| `public.revealedLitCount` | 全局 | 0..4 | 已揭晓亮牌张数 |
| `public.collectedPenaltyValue` | 全局 | -2000..2000 | 本队已收计分牌按当前公开状态的合计 |
| `score.myTeam` / `score.oppTeam` | 全局 | int32 | 当前局团队小分（R-50 个人正式分汇总），可为负；不含猪头数 |
| `round.index` | 全局 | 1..5 | 局序号 |
| `board.index` | 全局 | 1..20 | 副序号 |
| `trick.index` | 全局 | 1..13 | 墩序号 |

**约束**

1. 每个特征必须附测试向量（`Observation` + 候选 → 期望值），纳入跨语言一致性测试。
2. 已有特征语义不得在同一主版本内改变；语义变更须升 `pig.features` 主版本。
3. 特征值仅用整数；不得暴露 `dealSeed`、他人手牌、未揭晓亮牌等隐藏信息。
4. 策略包只能引用特征目录中已声明的特征；未知特征在安装期拒绝。
5. `card.penaltyValue` 与 `option.penaltyValue` 必须由插件按规则基线计算，策略包不得自行推导；测试向量至少覆盖：猪未亮/亮/窝猪、羊未亮/亮、红未翻倍/翻倍、变压器独拿/非独拿。

### 6.5 求值语义（规范性）

```text
evaluate(phase, obs, legal, ctx):
  cands = legal.options
  if len(cands) == 0: return ERROR(EMPTY_LEGAL_SET)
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
  tie == seeded:  seed = ctx.decisionSeed（32 字节）
                 idx = BE_u64(seed[0:8]) mod len(best)
                 返回 best 按规范编码排序后的第 idx 项
  tie == emptyFirst: 若 best 含空集动作，返回空集；否则按 lowestCanonical
```

要点：

1. 输出恒属于 `legal.options`，因此恒通过 `canonicalize(action) ∈ legalActions`。
2. `tie=seeded` 仅在 `purpose=DECIDE` 时使用 `decisionSeed`；缺失时退化为 `lowestCanonical`，并在审计中标记。字节序固定为**大端**；`len(best) ≤ 16` 时模偏置可忽略，若需严格均匀由解释器实现 rejection sampling。
3. 求值无副作用，同输入同输出，跨平台一致（仅整数）。
4. **声明式 `FULL` 语义**：`Observation.publicState` 为当前状态的紧凑快照，`publicEventsDelta` 为空数组，`deltaFromSeq = deltaToSeq = currentSeq`。解释器不得要求完整事件历史；需要历史统计的特征必须由插件在 `publicState` 中预计算。此条已在 SIS v1.0-r1 6.2 中同步（见第 13 章）。
5. 单次决策输入/输出必须满足 `CFG-15`；声明式解释器在 5 局 × 20 副规模下的 P95 决策耗时目标最终由《运行配置》给出。在目标发布前，MVP 参考基线为单核参考机 P95 ≤ 10 ms/决策；验收见 SPK-19。

### 6.6 示例（非规范性，仅演示格式）

```json
{
  "schema": "pig.declarative-policy/1",
  "featureCatalog": "pig.features/1",
  "phases": {
    "LIGHTING": {
      "scoreTerms": [
        { "id": "L1", "score": { "feat": "option.isEmpty" }, "weight": 100 },
        { "id": "L2", "score": { "feat": "option.containsKeyCard", "args": [ { "const": 1 } ] }, "weight": 200 },
        { "id": "L3", "score": { "feat": "option.containsKeyCard", "args": [ { "const": 0 } ] }, "weight": -400 },
        { "id": "L4", "score": { "feat": "option.containsKeyCard", "args": [ { "const": 3 } ] }, "weight": -100 }
      ],
      "select": { "by": "score", "tie": "emptyFirst" }
    },
    "PLAYING": {
      "scoreTerms": [
        { "id": "T1", "note": "对手赢墩时，垫出对其不利的计分牌",
          "when": { "op": "and", "args": [
            { "feat": "hand.isVoidInLeadSuit" },
            { "op": "not", "args": [ { "feat": "trick.isPartnerWinning" } ] }
          ] },
          "score": { "op": "neg", "args": [ { "feat": "card.penaltyValue" } ] },
          "weight": { "param": "dumpPenaltyWeight" } },
        { "id": "T2", "note": "搭档赢墩时，避免把负分牌送给搭档",
          "when": { "feat": "trick.isPartnerWinning" },
          "score": { "feat": "card.penaltyValue" },
          "weight": { "param": "partnerWinWeight" } },
        { "id": "T3", "note": "领出时偏向小牌",
          "when": { "feat": "trick.isLeading" },
          "score": { "op": "neg", "args": [ { "feat": "card.rank" } ] },
          "weight": { "param": "leadLowWeight" } }
      ],
      "select": { "by": "score", "tie": "seeded" }
    }
  }
}
```

牌面语义（哪些牌计分、领出偏好）以规则基线与拱猪插件为准。上例只演示结构，**不是** `builtin.pig.commonsense` 的最终策略；出厂策略必须通过第 14 章 SPK-26/SPK-27 的行为测试。

### 6.7 安装期静态校验

1. JSON Schema 通过；`schema`、`featureCatalog` 版本受支持；`featureCatalog` 与 manifest 一致。
2. `phases` 键与 `manifest.supportedPhases` 完全相等。
3. 全部 `feat`、`op`、`param` 已知；`feat` 参数个数、类型与值域匹配。
4. 深度、节点数、条目数不超限；`id` 唯一；`note` 长度受限。
5. 区间分析：按特征值域与权重范围，累计分不溢出 int64；无法证明则拒绝。
6. 每个 `param` 引用都存在于 `params.schema.json`，且类型可映射为整数。
7. `config/default.json`、全部 `presets/*.json` 通过 schema 校验；presetName 唯一。
8. `LIGHTING` 满足 6.2 的安全条件；`emptyFirst` 只出现在 `LIGHTING`。
9. `tie=seeded` 仅允许在 `purpose=DECIDE` 的决策点使用；缺失种子时退化规则已实现。
10. `parameterMigration` 若存在，必须通过 7.3 的 schema；否则仅允许同名同范围参数迁移。

---

## 7. 参数与 Profile

### 7.1 `params.schema.json`

使用 JSON Schema 2020-12 的受限子集；不支持浮点、字符串参数、数组、对象。enum 以整数表示，UI 标签通过 `x-labels` 提供，不参与求值或哈希。

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "dumpPenaltyWeight": {
      "type": "integer", "minimum": 0, "maximum": 1000, "default": 700,
      "x-label": "垫牌偏好"
    },
    "partnerWinWeight": {
      "type": "integer", "minimum": 0, "maximum": 1000, "default": 400
    },
    "leadLowWeight": {
      "type": "integer", "minimum": 0, "maximum": 1000, "default": 300
    },
    "lightMode": {
      "type": "integer", "enum": [0, 1], "default": 0,
      "x-labels": { "0": "NEVER", "1": "SAFE_ONLY" }
    }
  }
}
```

- `config/default.json` 与 `presets/*.json` 均为参数对象，必须通过本 schema。
- `int` 参数的值域必须落在 `[-1,000,000, 1,000,000]`；权重参数同样受限。
- 禁止字符串形式的 enum；CLI 可接受标签，但写入 Profile 前必须规范化为整数。

### 7.2 Profile 结构

```json
{
  "profileId": "me.aggressive",
  "revision": 3,
  "packageRef": { "packageId": "builtin.pig.commonsense", "version": "1.0.0", "checksum": "sha256:..." },
  "parameters": { "dumpPenaltyWeight": 900, "lightMode": 1 },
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
4. `ruleToggles` 的键必须是 policy.json 中存在的规则 id；缺省为 true；未知 id 拒绝。
5. 每次保存产生新 `revision`；旧 revision 不可修改，仅在无比赛/回放引用时可 `profile delete`。
6. `paramsHash` 按 3.3 计算；由 registry 生成，客户端提交值仅用于比对。
7. Profile 绑定到具体 `packageRef`（含 checksum）。包升级后旧 Profile 不自动迁移；通过 `profile migrate` 显式生成新 revision。
8. `profileId` 必须匹配 3.2 的正则；平台版还需绑定所有者，禁止跨用户读取/修改。
9. 并发保存必须携带 `expectedRevision`；不匹配返回 `PROFILE_REVISION_CONFLICT`，不得静默覆盖。

### 7.3 `parameterMigration`

manifest 的 `parameterMigration` 使用以下 schema；缺省为 `null`。

```text
parameterMigration {
  fromPackageChecksum: string,
  renames?: { oldName: newName },
  deletes?: string[],
  clamp?: { name: { min?: int, max?: int } },
  defaults?: { name: value },
  toggleRenames?: { oldId: newId }
}
```

迁移规则：

1. 先应用 `renames`，再应用 `deletes`，再应用 `clamp`，最后用 `defaults` 补齐新参数。
2. 被删除参数且无 `defaults` 时，迁移失败并列出参数名。
3. `toggleRenames` 只改 id；新包中不存在的 toggle 目标拒绝。
4. 迁移生成新 revision，旧 revision 保留；迁移结果必须通过新包 schema 与 `paramsHash` 校验。

---

## 8. 绑定、冻结与审计

### 8.1 开赛冻结

比赛创建时，`MatchScheduler` 把每个座位的 `StrategyRef` 解析成 `StrategyBinding` 并写入 `matchConfig`；此后不得变化。冻结项：

- `packageId`、`version`、`checksum`、`ruleBaselineHash`、`strategyApiVersion`
- `profileRevisionId`、`paramsHash`
- `engineKind`、`interpreterApiVersion`、`interpreterVersion`

### 8.2 与上游结构的关系

| 结构 | 状态 | 本规格要求 |
| --- | --- | --- |
| `VersionBinding`（TDD 4.5） | r1 已含 `strategyBindings` | 使用 3.2 的 `StrategyBinding`；不重复新增字段 |
| `DecisionRecord`（SIS 11.3） | r1 已含 `profileRevisionId`/`paramsHash`/`engineKind`/`interpreterVersion`；本次增加 `interpreterApiVersion` | 增加可选 `firedRuleIds`：按字典序排序、去重、仅审计，不参与动作哈希 |
| `StrategyConfig`（SIS 5.1） | r1 已含 `parameters`/`ruleToggles?` | `parameters` 传 `effectiveParameters`；`ruleToggles` 传 `effectiveToggles`；不另造 `effectiveToggles` 字段名 |
| 评估请求（Training 5.4） | r1 使用扁平 `StrategyRef` | 接受为 3.2 的简写；解析时补全 checksum |
| 重演（Training 9.2） | r1 已校验 `paramsHash` | 使用冻结的 effective 配置，不读取最新 Profile；缺失 Profile revision 时重演失败 |

### 8.3 解释器版本

- `engine.interpreter`（如 `pig.declarative/1`）是**API 主版本**；语义变更必须升主版本。
- `interpreterVersion` 是**精确 build**（如 `1.0.3`），写入 `StrategyBinding` 与 `DecisionRecord`。
- 旧版解释器必须保留以重演历史记录；不得用新版解释器静默重演旧记录。
- `featureCatalog` 版本由包 manifest 固定；插件版本由 `VersionBinding` 固定。两者共同决定特征语义。

### 8.4 重演

1. 校验 `VersionBinding`、`StrategyBinding`、`ruleBaselineHash`、包 checksum、`paramsHash` 与原始记录一致。
2. 使用冻结的 `effectiveParameters`/`effectiveToggles` 初始化策略；不读取最新 Profile。
3. 声明式策略按 `DecisionRecord` 重建 `Observation`/`LegalActionSet`/`DecisionContext`，调用解释器。
4. 回退/停用事件按 `DecisionRecord.fallbackStatus` 注入；不调用策略，不推进其状态。
5. 任一哈希不一致即失败并告警；不得“尽量重演”。

## 9. 生命周期、租约与引用计数

### 9.1 状态

```text
INSTALLED → VALIDATED → ENABLED ⇄ DISABLED → RETIRED → PURGED
                 │            │
                 └────────────┴──→ VALIDATION_FAILED → RETIRED
```

| 状态 | 含义 | 允许转换 |
| --- | --- | --- |
| `INSTALLED` | 已进入注册表，未校验 | `VALIDATED` / `VALIDATION_FAILED` |
| `VALIDATED` | 校验通过 | `ENABLED` / `RETIRED` |
| `ENABLED` | 可用于新比赛 | `DISABLED` / `RETIRED` |
| `DISABLED` | 暂停使用，保留内容与回放 | `ENABLED` / `RETIRED` |
| `RETIRED` | 已卸载；不可用于新比赛，保留内容 | `PURGED` |
| `PURGED` | 内容已删除；仅保留审计记录 | 无 |
| `VALIDATION_FAILED` | 校验失败；不可启用 | `RETIRED`（仅清理） |

- `VALIDATION_FAILED` 不是“永久不可清理”；允许 `uninstall` 进入 `RETIRED` 后 `purge`，避免失败包占空间。
- `PURGED` 后重新安装同一 `packageId+version` 创建新 `InstallRecord`，不是状态回退。

### 9.2 操作语义

| 操作 | 前置状态 | 效果 | 限制 |
| --- | --- | --- | --- |
| `install` | — | 安全解包到临时目录，校验后原子入 `store/`，进入 `INSTALLED` 并自动校验 | 同 `packageId+version` 已存在且 checksum 不同则拒绝；`builtin.*` 命名空间规则见 4.1 |
| `validate` | `INSTALLED` | 执行 5.3/6.7/启用前校验 | 不改变可选状态 |
| `enable` | `VALIDATED` / `DISABLED` | 进入可选列表 | `UNSIGNED_LOCAL` 的 wasm 包拒绝 |
| `disable` | `ENABLED` | **立即**从新比赛可选列表移除；进行中的比赛持租约不受影响 | 不是“到盘终才改状态”；老比赛靠租约保护 |
| `uninstall` | 任意非 `PURGED` | 进入 `RETIRED`；界面显示“已卸载” | 被排名赛引用则拒绝；`FALLBACK_BASELINE` 拒绝 |
| `purge` | `RETIRED` | 删除内容与从属 Profile revision | 移除本记录引用后剩余内容 `refCount` 必须为 0；受保护内容拒绝；`FALLBACK_BASELINE` 永不可 purge |
| `default set` | 目标 `ENABLED` 且非 `FALLBACK_BASELINE` | 更新 `DefaultPointer` | 只改指针，不改包 role；目标失效时原子回退 |
| `factory-reset` | — | 重置 `DefaultPointer` 与出厂 `DEFAULT` Profile；必要时从 `factory/` 重新导入 | 不触及 `USER` 策略与 `FALLBACK_BASELINE` |
| `profile delete` | 无比赛/回放引用 | 删除指定 Profile revision | 被引用时拒绝；若它是 `DefaultPointer` 的目标，必须先切换指针；用于清理不再需要的配置 |

### 9.3 默认策略的兜底

- 任意时刻每个 `gameId+ruleSetId` 必须存在可用的 `DefaultPointer`。
- 用户停用/卸载默认包时，registry 在同一事务内把指针切到出厂 `DEFAULT`；若出厂默认也不可用，先尝试从 `factory/` 重新导入；种子缺失才返回 `NO_DEFAULT_STRATEGY`，比赛创建失败而不是静默用错策略。
- 座位未显式绑定策略时使用 `DefaultPointer`；默认策略失败时仍走 `FALLBACK_BASELINE` 回退链。
- 默认策略（`role=DEFAULT` 或指针目标为 `USER`）不是回退基线，不享有回退等级；其失败最终仍回退到 `FALLBACK_BASELINE`。

### 9.4 内容级引用计数

`ContentRecord` 按 `checksum` 唯一：

```text
ContentRecord {
  checksum,
  refCount,
  protected: bool,        // FALLBACK_BASELINE / factory seed
  createdAt
}
```

`refCount` 由以下引用累加：

1. 未 `PURGED` 的 `InstallRecord`（每条记录算 1 次）；
2. 活跃 `Lease`；
3. 已完成比赛/回放/评估报告的引用；
4. 版本池成员；
5. 其他显式内容引用（如导出的重演包）。

**Profile 不计入内容 `refCount`**：Profile 是包的从属对象，`purge` 时级联删除；若 Profile 被比赛/回放引用，已由第 2/3 项覆盖。这样避免“refCount 含 Profile，但 purge 又要删 Profile”的死结。

规则：

- `DEFAULT` 与 `FALLBACK_BASELINE` 共享同一 checksum 时，`refCount` 至少为 2；purge 其中一条只减 1，内容保留。
- `protected=true` 的内容永不物理删除；`FALLBACK_BASELINE` 与 `factory/` 种子始终受保护。
- `purge` 事务顺序：先把目标 `InstallRecord` 从引用集合移除并减 1，再检查剩余 `refCount`；若为 0 且未受保护，删除内容并级联删除 Profile；否则只删除记录/Profile，内容保留。这样“记录自身算 1 次引用”不会导致永远无法 purge。

### 9.5 租约与并发

- 比赛创建时，`MatchScheduler` 在**同一事务**中完成：解析 `StrategyRef` → 校验 `ENABLED`/checksum/`paramsHash` → 插入 `Lease` → 增加内容 `refCount`。任何一步失败则回滚。
- 盘终、中止或重演结束时释放租约并减少 `refCount`。
- 租约持久化到 registry，带 `expiresAt` 与心跳；进程崩溃后启动对账：
  - 未过期且比赛可恢复：续租；
  - 已过期或比赛不可恢复：释放租约并记录审计。
- `purge` 使用排他事务/内容锁；在锁内先移除目标记录引用，再检查剩余 `refCount=0`，防止“检查后、删除前”被新比赛引用。
- `disable`/`uninstall` 与开赛竞争时，以事务内读到的状态为准：先取租约者继续，后到者看到新状态并拒绝。

### 9.6 出厂种子

- `factory/` 为只读种子区，保存出厂 `DEFAULT` 与 `FALLBACK_BASELINE` 的包内容及默认 Profile。
- `factory-reset` 不依赖可变 `store/` 中是否还有内容；必要时从 `factory/` 重新导入并创建新的 `InstallRecord`/Profile revision。
- 因此 `DEFAULT` 允许 `uninstall`/`purge`，但 `factory-reset` 始终可恢复；`FALLBACK_BASELINE` 本身仍不可 purge。

---

## 10. 注册表与存储

### 10.1 目录

```text
strategies/
├── store/sha256-<hex>/              // 不可变包内容，按 checksum 去重
├── profiles/<profileId>/rev-0001.json
├── factory/                          // 只读出厂种子
└── registry.db                       // SQLite（或经 StrategyRepository 抽象的等价存储）
```

`registry.db` 至少包含：`install_records`、`content_records`、`profiles`、`default_pointers`、`leases`、`audit_log`、`schema_migrations`。

### 10.2 InstallRecord

```text
InstallRecord {
  packageId, version, checksum,
  state: INSTALLED | VALIDATED | ENABLED | DISABLED | RETIRED | PURGED | VALIDATION_FAILED,
  role: DEFAULT | USER | FALLBACK_BASELINE,
  trust: PLATFORM_SIGNED | USER_SIGNED | UNSIGNED_LOCAL,
  engineKind: declarative | wasm,
  source: { origin: BUILTIN | IMPORTED | TRAINED, importedAt, trainingJobId? },
  validationReport: { checkedAt, items[], ok },
  installedBy, installedAt, stateChangedAt, stateChangeReason
}
```

引用计数不放在 `InstallRecord` 上，避免共享内容重复计数；由 `ContentRecord` 统一维护。`InstallRecord.engineKind` 使用 manifest 的小写值 `declarative|wasm`；`StrategyBinding`/`DecisionRecord` 使用大写枚举 `DECLARATIVE|WASM`，两者映射固定。

### 10.3 一致性

- 解包先写临时目录，校验通过后原子改名入 `store/`；失败不留残留。
- `store/` 与 `registry` 以 `checksum` 为唯一连接键；启动时扫描孤儿内容与缺失内容。
- 孤儿内容（`refCount=0` 且无安装记录）标记待清理，不自动删除；由 `purge` 或维护任务处理。
- 缺失内容（记录存在但目录不存在）标记 `CORRUPTED`，禁止用于新比赛并告警；回放失败需审计。
- registry schema 变更必须通过 `schema_migrations` 版本化；升级前备份。

---

## 11. 用户接口（CLI/API 同构）

```text
strategy install <file.gzpkg> [--trust local]
strategy validate <file.gzpkg>              # 本地预检，不安装
strategy list [--state ...] [--role ...]
strategy show <id@ver>
strategy verify <id@ver>                    # 重新校验 checksum/签名/静态规则
strategy enable | disable | uninstall <id@ver>
strategy purge <id@ver>
strategy default set <id@ver> [--profile <id>@<rev>]
strategy factory-reset
strategy upgrade <id@ver> --to <id@ver>     # 校验兼容性并保留旧版本
strategy export <id@ver> -o <file.gzpkg>
strategy profile create <id> --package <id@ver> [--preset <name>]
strategy profile set <id> key=value ... --expected-revision <n>
strategy profile unset <id> key ... --expected-revision <n>
strategy profile delete <id>@<rev>
strategy profile list <id>
strategy profile show <id>@<rev>
strategy profile diff <id> <revA> <revB>
strategy profile migrate <id> --to <id@ver>
strategy profile export <id>@<rev> -o <file.json>
pk run --a <ref> --b <ref> [--pairs N] [--dataset <id>] [--mode TEAM_MATCH]
pk report <evaluationId>
pk replay <evaluationId>
```

- `<ref>` 格式：`packageId@version[#profileId@revision]`。`packageId`/`profileId` 受 3.2 正则约束，不包含 `@`/`#`；未来若放宽，必须使用百分号编码。
- 缺省版本取已启用的最高版本；缺省 Profile 使用包默认参数。
- `--trust local` 只能**降级**为 `UNSIGNED_LOCAL`（用于本地练习），不能把未签名包升级为 `USER_SIGNED`/`PLATFORM_SIGNED`。
- `strategy export` 只导出包；Profile 通过 `profile export` 单独导出，避免“导出即改包身份”的歧义。

---

## 12. PK 流程

```text
1. 解析 A、B 的 StrategyRef → 校验状态为 ENABLED 且 trust 满足数据集要求
2. 生成 MatchSetup { mode: TEAM_MATCH, A→南北, B→东西, pairs: N, dataset }
3. 每个 pair 申请一个独立 seedSet；pair 内两场共用同一 seedSet 并换位
4. 每场开赛前在 registry 事务中冻结 StrategyBinding 并取租约
5. Runtime 为每座位建独立实例（声明式：独立解释器上下文；wasm：独立 Instance/Memory）
6. 裁判对局，写事件日志；DecisionRecord 含 paramsHash 与解释器版本
7. EvaluationEngine 输出 ΔA、置信区间、回退率；报告记录双方完整 StrategyBinding
8. 对局结束释放租约
```

- **`A→南北, B→东西`**：A 的策略包/Profile 同时用于南北两个座位，但必须是两个独立实例，禁止共享内存或跨座位状态。
- **`pairs: N`**：每个 pair 使用不同 seedSet；pair 内两场共享同一 seedSet 并交换座位。`seedSet[k]` 对应第 `k+1` 局。
- **休闲 PK**：数据集为 `TRAIN` 类，`UNSIGNED_LOCAL` 允许，结果不入排名。
- **评估赛/排名赛**：沿用 Training 规范的数据集与防探测要求，trust 须 ≥ `USER_SIGNED`，并由平台复评/重演；报告记录 trust 与 `paramsHash`。
- **调参对比**：A、B 引用同一包的不同 `profileRevisionId`，即可直接比较“调参前后”。
- **默认对手**：未指定 B 时取 `DefaultPointer` 指向的策略与其默认 Profile；若默认策略不可用，返回 `NO_DEFAULT_STRATEGY`。

---

## 13. 与上游规格的对齐状态

### 13.1 已落实项（无需再改上游）

| 旧问题 | 当前状态 |
| --- | --- |
| SIS 8.1 vs 10.4：亮牌空集与回退 | SIS v1.0-r1 8.1/10.4 与 Plugin v1.0-r1 7.8 已统一：允许不亮时 `lightingOptions` 必须含空集；回退优先空集，否则规范最小项 |
| SIS 8.2 vs 8.4：`requestId` | SIS v1.0-r1 8.4 已明确由 Runtime/Action Gateway 分配，策略不生成 |
| SIS 4.3：一盘内固定项不含参数 | SIS v1.0-r1 4.3 已加入 `profileRevisionId`/`paramsHash`/`engineKind`/`interpreterApiVersion`/`interpreterVersion` |
| SIS 12.2 / TDD 8.1：强制 `strategy.wasm` | 已支持 `engine.kind=declarative`，`strategy.wasm` 不再强制 |
| TDD CFG-26：兜底与默认混用 | TDD v1.1-r1 已拆分 `FALLBACK_BASELINE`/`DEFAULT`，并新增 CFG-35/36 |
| Training 3.7：悬空引用 | 已改为引用本规格全名，并支持声明式训练产出 |
| 索引：`roundIndex` 与 `seedSet[0]` | SIS v1.0-r1 7.2 已注明 `seedSet[k]` 对应第 `k+1` 局 |

### 13.2 本次已同步的上游修订

| 目标 | 修订 | 状态 |
| --- | --- | --- |
| Plugin Specification 14.7 | 按本规格 6.4 扩充 `pig.features/1` 并补测试向量 | 已同步 |
| SIS 6.2 | 第 4/8 条明确声明式 `FULL` 为紧凑 `publicState` 快照 | 已同步 |
| Training 5.4 | 接受 `StrategyRef` 可选 `checksum` 字段 | 已同步 |
| SIS 11.3 / TDD 4.5 | 增加 `interpreterApiVersion`；`interpreterVersion` 定义为精确 build | 已同步 |
| SIS 12.7 | 引用本规格 6.5 的 `FULL` 与 `emptyFirst` 语义 | 已同步 |
| SIS 11.3 | `DecisionRecord` 增加可选 `firedRuleIds`（仅审计，不参与动作哈希） | 已同步 |

仍需产品/规则负责人确认的事项见第 17 章；它们不影响本规格作为 MVP-1 的实现基线。

---

## 14. 验收（SPK-xx）

| 编号 | 内容 | 对应 |
| --- | --- | --- |
| SPK-01 | 声明式包通过静态校验；未知 `feat`/`op`/`param`、超深度、超节点、区间溢出被拒绝 | PLAT-30 |
| SPK-02 | 声明式策略输出恒属于 `legalActions`（随机状态属性测试，含亮牌阶段） | PLAT-01/11 |
| SPK-03 | 同输入跨平台输出一致；特征目录测试向量一致 | PLAT-25/29 |
| SPK-04 | filter 会筛空时被跳过；唯一合法动作直接返回 | R-49 |
| SPK-05 | `tie=seeded` 仅使用 `DECIDE` 种子；缺失时退化且审计标记；字节序一致 | PLAT-16 |
| SPK-06 | Profile 参数越界、未知参数/未知 toggle 被拒；合并后默认值与显式默认值哈希相同 | — |
| SPK-07 | 改 Profile 产生新 revision，旧 revision 不变；并发保存冲突被拒 | — |
| SPK-08 | 开赛后改 Profile、停用、卸载不影响进行中的比赛 | PLAT-05 |
| SPK-09 | 重演使用冻结配置，`paramsHash` 不一致则失败 | PLAT-13/28 |
| SPK-10 | 被租约、排名、回放引用的内容 purge 被拒；引用清零后可 purge | — |
| SPK-11 | `FALLBACK_BASELINE` 不可停用、卸载、配置、purge | PLAT-18 |
| SPK-12 | 卸载/停用 `DEFAULT` 后系统仍有可用默认策略；`factory-reset` 可恢复 | — |
| SPK-13 | `UNSIGNED_LOCAL` 包不得进入排名赛；用户 wasm 在沙箱未就绪时被拒 | PLAT-07/20 |
| SPK-14 | 安装中断或校验失败不留残留，`registry` 与 `store/` 一致 | — |
| SPK-15 | 同包不同 Profile 的 PK 报告同时记录双方 `StrategyBinding` | PLAT-15 |
| SPK-16 | 训练引擎产出的声明式包（调优权重）可直接安装并 PK | Training 3.7 |
| SPK-17 | `DEFAULT` 与 `FALLBACK_BASELINE` 共享 checksum 时，purge 其中一条不删除另一条内容 | 内容级引用计数 |
| SPK-18 | 并发 `purge` 与开赛/取租约竞争：要么取租约成功、要么 purge 成功，不得两者同时发生 | 9.5 |
| SPK-19 | 声明式 `FULL` 在 5 局 × 20 副规模下单次输入 ≤ 1 MiB，P95 决策耗时达标 | 6.5 |
| SPK-20 | `paramsHash` 跨语言 golden vectors 一致；enum/bool/缺省值规范化一致 | 3.3 |
| SPK-21 | 用户包不能伪造 `builtin.*` 命名空间或 `FALLBACK_BASELINE` role | 4.1 |
| SPK-22 | 恶意 zip（路径穿越、符号链接、重复条目、zip bomb、超大文件）被拒绝 | 5.3 |
| SPK-23 | `profile migrate` 正确处理重命名/删除/范围收缩/新增默认值；失败可回滚 | 7.3 |
| SPK-24 | `DEFAULT` 被 purge 后 `factory-reset` 仍能从 `factory/` 恢复 | 9.6 |
| SPK-25 | `USER_SIGNED` 必须匹配已注册公钥；未注册/吊销密钥不得进入排名 | 4.2 |
| SPK-26 | `LIGHTING` 安全条件生效：默认不会意外亮猪/亮红；`emptyFirst` 行为正确 | 6.2/6.5 |
| SPK-27 | 特征目录全部测试向量通过，含猪/羊/变/红、红桃翻倍、首引限制、搭档赢墩 | 6.4 |
| SPK-28 | 进程崩溃后租约对账：可恢复比赛续租，不可恢复比赛释放租约 | 9.5 |

**测试层次**：单元（解释器、表达式、校验器、合并与哈希）；集成（安装→配置→PK→回放全链路）；对抗（畸形 JSON、恶意大文件、zip 路径穿越、权重溢出、并发卸载与开赛竞争、密钥伪造）。

---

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
| `PKG_UNSAFE_ARCHIVE` | 压缩包含路径穿越、符号链接、重复条目等 |
| `ARCHIVE_LIMIT_EXCEEDED` | 解压大小、条目数或压缩比超限 |
| `PACKAGE_TOO_LARGE` | 包体积或加载时间超限 |
| `PACKAGE_NAMESPACE_RESERVED` | 使用保留命名空间或伪造 role |
| `PROFILE_INVALID_PARAM` | 参数越界或类型错误 |
| `PROFILE_UNKNOWN_PARAM` | 未知参数或未知 toggle |
| `PROFILE_PACKAGE_MISMATCH` | Profile 与包 checksum 不匹配 |
| `PROFILE_REVISION_CONFLICT` | 并发保存的 `expectedRevision` 不匹配 |
| `STRATEGY_IN_USE` | 被租约或引用阻止操作 |
| `STRATEGY_PROTECTED` | 对 `FALLBACK_BASELINE` 的受限操作 |
| `TRUST_INSUFFICIENT` | 信任级别不满足用途 |
| `NO_DEFAULT_STRATEGY` | 无可用默认策略 |
| `INTERPRETER_UNSUPPORTED` | 解释器主版本不受支持 |
| `FEATURE_CATALOG_UNSUPPORTED` | 特征目录版本不受支持 |
| `FACTORY_SEED_MISSING` | 出厂种子缺失，无法 factory-reset |
| `LEASE_CONFLICT` | 租约获取与 purge/状态变更冲突 |

对策略侧返回的错误仍遵守 SIS 8.5 脱敏要求；本章错误仅用于管理面（安装、配置、卸载），不进入对局内的策略通道。

---

## 16. 实施顺序

| 阶段 | 内容 |
| --- | --- |
| MVP-1 | `pig.features/1` 特征目录与测试向量；声明式解释器（含 `emptyFirst`、紧凑 `FULL`）；`builtin.pig.commonsense` 默认包；AI vs AI |
| MVP-2 | registry、`store/`、`ContentRecord`、Profile、`paramsHash`；基础 PK（同包不同 Profile 对比） |
| MVP-3 | install/enable/disable/uninstall/purge、租约、并发事务、启动对账；wasm 引擎作为独立开关接入同一注册表 |
| MVP-4 | 训练引擎产出声明式包（调优权重）；`profile migrate`；出厂种子与 `factory-reset` |
| MVP-5 | 评估引擎、排名赛、完整报告与 `pk replay` |

- **WASM 与沙箱单列**：不要把“第三方 wasm 可用”与“生命周期可用”绑在同一里程碑；MVP-3 只要求注册表能接入已审计的 wasm 包。
- **基础 PK 提前**：用户核心诉求是“导入策略并 PK”，不应等到 MVP-5；MVP-2 即可支持声明式包的基础 PK。

---

## 17. 待确认问题

1. **`pig.features/1` 最终集合与精确语义**：尤其是 `card.penaltyValue`、`option.penaltyValue`、`score.*`、`public.firstLedSuitStatus`。负责人：规则基线 + 插件。
2. **声明式 `FULL` 的最终语义**：紧凑 `publicState` 快照（本规格建议）还是完整事件历史。负责人：SIS + 插件。
3. **`USER_SIGNED` 的密钥注册与排名信任**：MVP 本地密钥表是否足够；平台版如何绑定账号/吊销。负责人：平台安全。
4. **用户 wasm 策略的时间表**：是否在 MVP-3 前承诺；若承诺，沙箱与签名审计需单列。负责人：产品 + 平台。
5. **`packageType=PLAY_POLICY` 同时覆盖 LIGHTING/PLAYING 是否正式允许**：本规格按“允许，以 `supportedPhases` 为准”处理，需 Plugin/SIS 确认。
6. **出厂 `DEFAULT` 的 purge 策略**：本规格允许 purge 但保留 `factory/` 种子；是否改为“出厂版本禁止 purge”需产品确认。

---

**Strategy Package & Profile Specification v0.2 结束。**
