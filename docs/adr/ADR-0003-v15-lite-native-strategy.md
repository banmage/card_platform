# ADR-0003：V1.5-lite 原生策略执行模型

- **状态**：提议（待产品/技术/规则负责人签认）
- **日期**：2026-12-06
- **决策者**：产品负责人、技术负责人、规则负责人
- **关联文档**：[拱猪策略V1.5_Phase1接口与落地方案（归档）](../_archive/拱猪策略V1.5_Phase1接口与落地方案.md)、[拱猪策略V1.5_评审修订清单（归档）](../_archive/拱猪策略V1.5_评审修订清单.md)、[拱猪亮牌策略 V1.8](../拱猪亮牌策略_V1.8.md)、[拱猪出牌策略与信号系统 V1.5.1](../拱猪出牌策略与信号系统_V1.5.1.md)
- **上游依据**：[对家拱猪·系统开发硬规则 v1.0](../对家拱猪·系统开发硬规则%20v1.0.txt)、[Strategy Interface Specification v1.0](../Strategy%20Interface%20Specification%20v1.0.txt)
- **变更对象**：ADR-0002 §2.1“第一阶段实际决策引擎为参数化基线适配器”的排他性表述；不改变策略包、Profile、Binding 的数据格式。

## 1. 背景

ADR-0002 规定第一阶段只执行 `PARAMETER_ADAPTER`，声明式解释器延期。该决策解决了“策略包已校验但执行语义未定义”的风险，但也把可执行能力限制在 7 个参数上。

V1.5.1 亮牌规格要求姿态闸门、分级表否决层、关键牌结构评估和组合复核；出牌规格要求公开状态、规则优先级、末家确定和信号日志。这些能力无法用现有声明式 policy 表达，也不适合塞进 7 个参数。

如果继续只允许 `PARAMETER_ADAPTER`，V1.5.1 无法落地；如果直接实现完整声明式解释器，又会一次性引入特征目录、表达式求值、PBS/HCE/StateValue 和信号推理，超出第一阶段风险预算。

因此需要一个中间决策：**平台内置原生 V1.5-lite 策略**，作为独立实现接入 `StrategySession`，baseline 保留为 fallback 与校准基准。

## 2. 决策

### 2.1 新增平台内置原生策略实现

1. 在 `packages/pig-strategy` 新增 `v15-core` 原生实现，提供与 baseline 相同的 `StrategySession` 边界。
2. `v15-core` 只实现 V1.5-lite 范围：
   - 亮牌：姿态闸门、`V→S→A→B→C→D` 分级、关键牌结构评估、组合复核；
   - 出牌：不依赖 PBS 完整采样、HCE 概率校准、StateValue 表的核心规则子集；
   - 信号：只生成日志，`λ_sig = 0`，不进入评分。
3. `v15-core` 不读取隐藏信息；只消费 `LightingContext`、`PlayDecisionContext` 中的公开字段和自己的手牌。
4. 所有决策必须先由规则引擎给出合法集合；`v15-core` 不得自行构造候选。异常或字段缺失时回退 baseline，并记录回退原因。

### 2.2 baseline 保留

- `baselineStrategy` 不删除，继续作为：
  - `v15-core` 异常时的安全回退；
  - 同种子 A/B 的固定基准；
  - 离线校准的对照实现。
- PR6 已在 A/B 通过不劣化检查后把无绑定策略包牌局的默认实现切换为 `v15-core`；绑定策略包仍按 `baseline + PARAMETER_ADAPTER` 执行，baseline 同时保留为回退与 A/B 基准。
- 回退开关：`CARD_PLATFORM_STRATEGY_IMPL=baseline | v15-core`（环境变量名可在实现时调整，但必须可回滚）。

### 2.3 执行模型标识

- `v15-core` 的内部执行模型标识为 `NATIVE_V15_CORE`。
- 第一阶段不把该值加入公共 `ExecutionModel` 联合类型，避免策略包/Binding 格式提前扩散；只在策略会话元数据、决策日志和 A/B 报告中记录。
- 第二阶段需要对外暴露时，再按 Strategy Package & Profile 规格新增执行模型并补迁移说明。

### 2.4 与 ADR-0002 的关系

- ADR-0002 继续约束**第三方策略包**：声明式 package 仍不执行 filters/scoreTerms，仍只接受参数化适配。
- 本 ADR 只新增**平台内置**原生策略；不改变第三方包的校验、启用、Binding 和生命周期。
- UI/CLI 必须区分：
  - `PARAMETER_ADAPTER`：baseline + Profile；
  - `NATIVE_V15_CORE`：平台内置 V1.5-lite；
  - 声明式解释器：仍未实现。

## 3. 影响

- `packages/pig-strategy/src/v15/` 新增原生实现；`createStrategySession` 增加 `implementation` 选项，无绑定牌局默认 `v15-core`（PR6 切换），可用环境变量回退 `baseline`；绑定策略包仍默认 `baseline`。
- `strategyId`、`strategyVersion`、`configurationHash` 必须包含实现标识，避免 A/B 记录混用。
- UI 策略面板必须显示“当前为 V1.5-lite，非完整 V1.5”，并列出生效/未生效范围。
- 牌桌推荐必须可解释且只读：亮牌阶段可默认预选推荐亮牌但仍允许手动调整/不亮；出牌阶段悬浮推荐牌展示策略条款与玩家视角公开状态（主要矛盾、威胁、关键牌判断）。推荐关闭后不显示箭头与说明，正式动作不受影响。
- 现有 baseline 测试保持不变；新增 `v15-core` 黄金向量、信息边界、确定性和回退测试。
- PBS 完整采样、HCE 概率校准、StateValue、TL-01～04、信号评分仍后置。

## 4. 验证

- `v15-core` 在所有测试向量中返回合法集合内的决策。
- 同公开状态 + 同合法集合 + 同 seed 输出一致；无 RNG、时间或 Map 遍历依赖。
- 只改隐藏手牌、公开信息不变时，输出不变。
- 推荐悬浮说明只能读取公开状态与自己的手牌；不得因其他玩家隐藏手牌变化而改变解释内容。
- 强制 `v15-core` 抛错时回退 baseline，并在决策日志记录回退原因。
- baseline 与 `v15-core` 同种子 A/B 可复现，报告包含 `implementation`、`strategyVersion`、`configurationHash`。
- UI 不宣称“完整 V1.5 已生效”。

> 2026-12-06 A/B：首次 100 seed/500 局为 `v15-core` 破产局 82 vs baseline 14、平均单局小分 -307.30 vs -172.53，未通过不劣化检查。经 T1～T4 调优后复测为 **破产局 1 vs 14、平均单局小分 -129.07 vs -172.53**，300 seed/1,500 局为 **12 vs 44**，已通过不劣化检查；**无绑定牌局的默认实现已切换为 `v15-core`**，绑定策略包仍走 baseline 适配器，baseline 保留回退。详见 [A/B 回归报告（归档）](../_archive/拱猪策略V1.5_Phase1_AB回归报告.md)。

## 5. 重新评审条件

- 产品要求第三方策略包使用 V1.5 规则；
- 需要把 `NATIVE_V15_CORE` 写入公共 `ExecutionModel` 或 Binding 格式；
- PBS/HCE/StateValue/TL 进入第一阶段；
- 信号从日志升级为正式评分；
- Strategy Package & Profile 规格变更执行模型。
