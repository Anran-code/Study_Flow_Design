# 参考注释（董泽福：UX / 人机交互）

要求：每人一条，**200–300 words**，写清"支持哪项设计决策"和"适用边界"。
注意：Part I 中 R04 的注释只有 50 words（见 SRS §9），**不能直接复用**，本文为扩写版。

---

## R04 Amershi et al. (2019), Guidelines for Human-AI Interaction

Amershi, S., Weld, D., Vorvoreanu, M., Fourney, A., Nushi, B., Collisson, P., Suh, J., Iqbal, S., Bennett, P. N., Inkpen, K., Teevan, J., Kikin-Gil, R., & Horvitz, E. (2019). Guidelines for Human-AI Interaction. *Proceedings of the 2019 CHI Conference on Human Factors in Computing Systems*. ACM. DOI: 10.1145/3290605.3300233

### 注释（约 250 words）

This paper consolidates eighteen interaction guidelines for systems that use AI, organised by when they apply: at first contact, during interaction, when the system is wrong, and over time. Each guideline is phrased as a testable expectation about how a system should communicate its capabilities, make its suggestions correctable, and support recovery, and the authors derive them by validating candidate guidelines against a large set of published examples.

The design of StudyFlow's scheduling and confirmation screen uses these guidelines as a checklist rather than as evidence. Three of them drive concrete decisions. First, making AI output correctable rather than final motivates the rule that a scheduling proposal is never applied automatically: the proposal carries its input versions and a diff against the current plan, and the user must confirm it. Second, supporting efficient invocation and dismissal motivates keeping proposal generation and recomputation on the same screen as the availability windows and conflicts that determine the result, instead of hiding them behind a separate assistant view. Third, supporting recovery from errors motivates specifying separate states for a stale proposal, an unresolved conflict, a scheduler that found no solution, and a revoked permission, each with its own return path and with the currently effective plan version always visible.

The boundary matters for the report. The guidelines describe interaction patterns, not measured outcomes; citing them does not show that StudyFlow's screen is usable. That claim requires the user-task evaluation listed in the Part III validation plan, with its own task materials and recording template. The guidelines also say nothing about whether a schedule satisfies hard constraints, which is why constraint validation is assigned to a deterministic service and kept visibly separate from the model's explanation.

---

## 备选：若课程要求本轮新增一条来源

下列方向与本设计相关，但**书目信息尚未核对**，采用前须按 Part I 的核对方式（出版社页 / DOI）确认，不得直接写入正式文档：

| 候选方向 | 支撑的设计决策 | 状态 |
|---|---|---|
| 可用性启发式（如 Nielsen 的十条启发式） | 确认前展示差异、错误信息可理解 | ☐ 待核对书目 |
| 以人为中心的 AI 交互（如 Shneiderman 的相关论述） | 人工控制权、可恢复性 | ☐ 待核对书目 |

> 建议：本轮仍用 R04 扩写版，不引入未核对来源；新增来源的成本是核对书目 + 写 200–300 词，收益有限。

## 自查

- [x] 词数 200–300（正文约 250 words，不含书目与标题）
- [x] 写清"支持哪项决策"（可修正性 → 草案必须人工确认；差异与影响前置；四类失败状态与返回路径）
- [x] 写清"适用边界"（指南不等于可用性证据；不涉及约束校验）
- [x] 书目与 DOI 沿用 Part I 已核对版本，未重新编造
