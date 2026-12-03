# 参考注释 AI 编排与排程

李一芃 2454326 · 2026-11-13 · 两条英文注释各 200–300 words

## R-AI1 有界工作流

Anthropic. [Building effective agents](https://www.anthropic.com/research/building-effective-agents). 2024. 官方工程文章，访问于2026-11-13。支持 ADR-004 的编排取舍。

### Annotation R-AI1

This engineering article distinguishes workflows, where predefined code paths coordinate models and tools, from agents that dynamically choose their own actions. It recommends starting with a simple approach and increasing autonomy only when the task benefits from it. It also discusses how additional abstractions can make the underlying prompts and responses harder to inspect. These distinctions inform StudyFlow's choice of a bounded planning workflow rather than an open-ended tool-selection loop.

StudyFlow already knows the essential steps: read confirmed assignment facts and availability, interpret an optional preference, solve the scheduling problem, validate the candidate, and save a proposal. Our design therefore assigns this sequence to ordinary application code. The model may interpret whether the user prefers early completion or preserving an existing arrangement, but it cannot redefine task effort, change deadlines, or invoke formal confirmation. The same workflow remains usable with the model disabled. This is our application of the article's design principles, rather than a claim that the article evaluates student scheduling.

The decision has a practical cost: unsupported preferences require an explicit product change or a user correction in the structured form. We accept that limitation because a small course project benefits from visible control flow and reproducible failure handling. The article does not establish StudyFlow's correctness, response time, or user acceptance. Part III must verify timeout degradation, invalid model output, interrupted workers, and cancellation before proposal persistence. Those checks will determine whether the chosen amount of model assistance is useful without making the core planning function depend on model availability.

## R-SCH1 约束排程与求解状态

Google. *OR-Tools Documentation*: [CP-SAT Solver](https://developers.google.com/optimization/cp/cp_solver) and [The Job Shop Problem](https://developers.google.com/optimization/scheduling/job_shop). 官方技术文档，访问于2026-11-13。支持 ADR-005 的区间模型与结论分类。

### Annotation R-SCH1

The OR-Tools documentation provides a concrete basis for representing scheduling constraints with integer variables and task intervals. Its job-shop example expresses task precedence and exclusive use of a resource. StudyFlow adapts these ideas by treating each student's time as a resource and retaining the assignment's existing task owners. The CP-SAT guide also separates feasible and optimal solutions from proven infeasibility, an invalid model, and an unknown result after a stopping limit. This distinction directly informs our public result types.

Our design uses integer seconds relative to a planning boundary, allowing task starts only inside confirmed availability after existing reservations are removed from the simulation. It does not round all starts onto a coarse display grid. Dependencies constrain successor starts, while non-overlap constraints prevent one student from receiving simultaneous tasks. A separate candidate validator checks the returned schedule and is reused when a person later confirms the proposal against current data. These availability, ownership, versioning, and confirmation rules are StudyFlow's additions, not features supplied by the job-shop example.

The documentation cannot justify treating missing availability as zero capacity. Our workflow first requests missing information when unknown dates could change a failed result. It also cannot prove that our model captures every requirement correctly. Part III must execute the existing twenty-five cases, verify exact boundaries and time zones, and inject invalid candidates and interrupted searches. A solver result is evidence about the encoded problem; its assumptions, input snapshot, and fixed arrangements must accompany any infeasibility conclusion. Measured performance on the intended environment will determine whether the selected search budget is adequate.

两条参考支持具体设计方法；本项目的超时数值、工作流选择和验证门槛来自设计取舍及已有 SRS，不是上述来源给出的性能保证。
