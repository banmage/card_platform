# ADR-0002：第一阶段策略执行模型与声明式解释器延期

- **状态**：已采纳（项目负责人于 2026-12-04 确认）
- **日期**：2026-12-04
- **决策者**：产品负责人、技术负责人
- **关联文档**：[第一阶段项目开发计划](../第一阶段项目开发计划.md)、[第一阶段综合技术设计文档](../第一阶段综合技术设计文档.md)、[Strategy Package & Profile Specification v0.2](../Strategy%20Package%20%26%20Profile%20Specification%20v0.2.md)、[Strategy Interface Specification v1.0](../Strategy%20Interface%20Specification%20v1.0.txt)
- **变更对象**：第一阶段 1A 的策略执行范围；不修改策略包、Profile、Binding 的数据格式，不改变后续阶段的解释器目标。

## 1. 背景

第一阶段需要在已有规则内核、亮牌/出牌逻辑和策略包生命周期的基础上，尽快交付一个可玩的纵向切片，并验证策略数据格式、导入导出、加载和替换。完整实现 `pig.declarative/1` 解释器需要补齐特征目录求值、表达式边界、信息隔离、确定性 tie-break、回退与审计，成本高且会推迟 UI 与联网联调。

当前 `strategy-runtime` 已完成 manifest/policy/params schema 校验、checksum、Profile revision、registry、租约、引用计数、默认指针和导入导出；`pig-strategy` 已提供参数化基线适配器。为避免“策略包已通过校验但执行语义未定义”，需要明确第一阶段实际执行模型。

## 2. 决策

### 2.1 第一阶段执行模型

1. 1A 的实际决策引擎为**参数化基线适配器**（execution model：`PARAMETER_ADAPTER`），执行 `pig-strategy` 的基线亮牌/出牌逻辑，并按 Profile 生效参数调整偏好。
2. `policy.json` 继续按 `pig.declarative-policy/1` 做结构校验、版本冻结和 checksum 保护，但**第一阶段不执行其中的 filters/scoreTerms**。UI、CLI 和验收不得声称任意声明式 policy 已生效。
3. 第一阶段支持的可执行参数固定为：
   - `light.pig`
   - `light.sheep`
   - `light.transformer`
   - `light.heartA`
   - `play.preserveKeyCards`
   - `play.preferLowerRank`
   - `play.dumpPenalty`
4. `enable` 和 `resolveBinding` 必须做**执行能力检查**：参数 schema 含未支持参数时，包可以保持 `VALIDATED`，但不得进入 `ENABLED`，返回 `PACKAGE_UNSUPPORTED_EXECUTION`。不得静默忽略策略意图。
5. `StrategyBinding` 冻结 `executionModel`、声明的 `interpreterApiVersion`、实际适配器版本、package checksum、Profile revision 和 `paramsHash`；进行中比赛不受后续停用/卸载影响。
6. 声明式解释器延期到 1C 或后续独立工作包。延期不改变策略包、Profile、Binding、registry 或 CLI 的格式；后续替换执行器时保持 `StrategySession` 边界不变。

### 2.2 与上游规格的关系

- 本 ADR 只限定第一阶段“实际执行什么”，不否认 `pig.declarative/1` 作为后续目标格式。
- 策略包仍按 Strategy Package & Profile v0.2 校验；`policy.json` 仍是包身份的一部分，并参与 checksum。
- 后续实现解释器时，必须新增解释器版本、黄金向量、信息隔离和重演测试，并按规格保留旧解释器版本以重演历史记录。

## 3. 影响

- 计划中的 1A 拆分为“策略执行边界与能力检查”“策略数据闭环”“浏览器端策略运行时”“UI 纵向切片”“视觉验收”五个子阶段。
- 工厂包和示例包只能使用上述可执行参数；新增参数必须先扩展适配器和测试，或在解释器阶段实现。
- UI 策略面板必须显示执行模型和“本期仅参数化策略”的提示；不支持的包显示校验/启用错误。
- 评估、复盘和决策记录冻结 `executionModel`，避免把参数化适配器的结果误记为解释器结果。

## 4. 验证

- 支持参数的最小/最大边界、默认值、preset、Profile 覆盖和 `paramsHash` 可复现。
- 含未支持参数的包：`VALIDATED` 可保存，`ENABLED`/绑定被拒绝。
- 同一 package + Profile + seed 的对局结果可复现。
- 停用/卸载进行中比赛使用的包不影响该比赛；`purge` 被租约/引用计数阻止。
- 后续解释器实现后，同一绑定可明确区分 `PARAMETER_ADAPTER` 与 `DECLARATIVE_INTERPRETER`，不静默重演。

## 5. 重新评审条件

- 产品要求用户策略包中的 filters/scoreTerms 在 1A 内实际生效；
- 需要导入超出参数化能力的第三方声明式包；
- 解释器实现完成并准备替换适配器；
- Strategy Package & Profile 规格或 Strategy Interface 规格变更执行语义。
