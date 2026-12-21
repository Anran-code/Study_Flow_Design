# U02 场景材料来源与版本

更新：2026-12-21

> 这些图是**旧版 UI / 设计原型 / 模拟响应**材料，不是 PR #2 合入后的最终 UI 截图。
> 用它做 U02 时，报告材料一栏要写清“旧版界面 + 模拟响应 / 原型图”，不能写成最终应用截图。

| 场景 | 文件 | 来源 | 备注 |
|---|---|---|---|
| S1 过期 | `S1_before_confirm.png` → `S1_stale.png` | 2026-12-14 旧版应用截图 | 用这两张。`S1_after_confirm.png` 是另一条“成功产生 v1”的流程，不要与 `S1_stale`（尚无正式计划）拼在一起 |
| S2 确认时被抢占 | `S2_conflict.png` | 2026-12-21，旧版 UI 真实 Chrome + **模拟 409 SCHEDULE_CONFLICT 响应**（本地代理拦下确认 POST，未提交到后端） | 页面文案：「时段已被占用」+ 下一步 |
| S3 候选违规 | `S3_violation.png` | 2026-12-21，旧版 UI 真实 Chrome + **模拟 422 CONSTRAINT_VIOLATION**（violations: OUTSIDE_AVAILABILITY, DEPENDENCY_ORDER；本地代理拦截） | 页面文案：「草案违反硬约束」+ 两条违规 + 下一步 |
| S4a / S4b 未找到 vs 已证明不可行 | `S4_not_found_vs_infeasible.png` | `design/assets/UI-03d_排程失败_未找到与不可行.png` 的设计原型图（Part II） | 左：情况 A 未找到；右：情况 B 已证明不可行 + 证明依据。这是**原型图**，不是应用运行截图 |
| S5 结果待核实 | `S5_unsettled.png` | 2026-12-14 旧版应用截图 | |
| S6 无权限 | `S4_no_permission.png` | 2026-12-14 旧版应用截图 | 文件名沿用旧编号 S4，内容是无权限 |

## 生成说明（S2 / S3）

- 脚本：`.data/tmp/capture_u02_s2s3.mjs`（本地临时；核心是本地 HTTP 代理只对 `POST .../plan-confirmations` 返回预设的 409/422 JSON，其余请求转发到 Vite）。
- 生成前执行过 `python -m scripts.reset_demo --yes` → `python -m scripts.seed_demo`，所以页面里有种子草案 `group-a-proposal`（**非算法生成**）。
- 这两张用于“失败提示是否可理解”的 U02；**不能**当作后端真的发生了抢占/候选违规的证据。真实的 409/422 行为已有后端/前端自动化测试。
- 若 PR #2 合并后要按最终 UI 出正式版，需重拍这些场景。

## 给参与者看时的顺序

无轮换（本次 5 人全体）：S1 → S2 → S3 → S4a → S4b → S5 → S6。
S4a/S4b 共用 `S4_not_found_vs_infeasible.png` 一张对照图：先问左侧（S4a 未找到），再问右侧（S4b 已证明不可行），或直接让参与者指出“哪边是未找到、哪边是已证明不可行”。
