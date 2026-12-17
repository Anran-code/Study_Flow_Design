# StudyFlow 前端（董泽福 · D-01 / D-02）

React 19 + TypeScript + Vite 8。**没有 mock 主流程**：所有页面都调用真实 FastAPI 后端。

## 运行

先启动后端（见 [backend/README.md](../backend/README.md)），再：

```powershell
cd frontend
npm install
npm run dev
# 打开 http://127.0.0.1:5173
```

演示账号：`yong` / `dong` / `li`，口令由组内统一设置。

`vite.config.ts` 把 `/api` 和 `/health` 代理到 `http://127.0.0.1:8000`。**必须走同源代理**：后端没有启用 CORS，会话 Cookie 是 HttpOnly，跨域会直接失败。后端地址不同时设置环境变量：

```powershell
$env:STUDYFLOW_API_ORIGIN = 'http://127.0.0.1:8000'
```

## 命令

| 命令 | 作用 |
|---|---|
| `npm run dev` | 开发服务器（5173） |
| `npm run typecheck` | 类型检查，0 错误 |
| `npm run build` | 生产构建到 `dist/` |

## 页面

| 路由 | 页面 | 对应 |
|---|---|---|
| `/availability` | 我的可用时间 | UC-05 / D-02 |
| `/plans` | 排程与计划确认 | UC-08 / D-02 |
| `/requirements` | 作业要求确认 | D-01 |
| `/tasks` | 任务与依赖 | D-01 |
| `/delivery` | 交付完整性检查 | D-01 |

## 三个必须守住的实现约束

1. **写请求必须带 `X-CSRF-Token`**。CSRF token 只存在于内存，页面刷新后需要重新登录。
2. **断网或 503 时确认结果待核实**。优先用原幂等键和原请求体核实，也可点“刷新当前版本”查询历史中的同一草案，或关闭提示。关闭不会撤销已提交的计划。
3. **未填 / 已确认有空 / 明确无空**是三种不同状态，任何页面都不能合并显示。

## 已知限制

- 没有过期草案时，仍通过[规划 API](../docs/李一芃_实现交接.md)发起排程。已有过期草案时，管理者可直接在计划页展开“重新排程”，核对北京时间、选择算法，生成新草案。两种方式都需要启动规划 Worker。待确认草案与过期草案分开显示，演示样例单独标注。
- 计划、任务和要求页共用当前空间，优先选择用户可管理的空间。演示环境仍采用每个空间一个 `<workspaceId>-assignment` 的约定。
- 没有证据新增表单，只有核验/撤销核验（后端新增接口已就绪）。
- 未做响应式移动端适配，按桌面 1280+ 设计。
