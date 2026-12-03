# Annotated Reference · UX and Human–AI Interaction

## R04 Amershi et al. (2019), Guidelines for Human-AI Interaction

Amershi, S., Weld, D., Vorvoreanu, M., Fourney, A., Nushi, B., Collisson, P., Suh, J., Iqbal, S., Bennett, P. N., Inkpen, K., Teevan, J., Kikin-Gil, R., & Horvitz, E. (2019). Guidelines for Human-AI Interaction. *Proceedings of the 2019 CHI Conference on Human Factors in Computing Systems*. ACM. DOI: 10.1145/3290605.3300233

### 注释（约 250 words）

This paper consolidates eighteen interaction guidelines for systems that use AI, organised by when they apply: at first contact, during interaction, when the system is wrong, and over time. Each guideline is phrased as a testable expectation about how a system should communicate its capabilities, make its suggestions correctable, and support recovery, and the authors derive them by validating candidate guidelines against a large set of published examples.

The design of StudyFlow's scheduling and confirmation screen uses these guidelines as a checklist rather than as evidence. Three of them drive concrete decisions. First, making AI output correctable rather than final motivates the rule that a scheduling proposal is never applied automatically: the proposal carries its input versions and a diff against the current plan, and the user must confirm it. Second, supporting efficient invocation and dismissal motivates keeping proposal generation and recomputation on the same screen as the availability windows and conflicts that determine the result, instead of hiding them behind a separate assistant view. Third, supporting recovery from errors motivates specifying separate states for a stale proposal, an unresolved conflict, a scheduler that found no solution, and a revoked permission, each with its own return path and with the currently effective plan version always visible.

The boundary matters for the report. The guidelines describe interaction patterns, not measured outcomes; citing them does not show that StudyFlow's screen is usable. That claim requires the user-task evaluation listed in the Part III validation plan, with its own task materials and recording template. The guidelines also say nothing about whether a schedule satisfies hard constraints, which is why constraint validation is assigned to a deterministic service and kept visibly separate from the model's explanation.
