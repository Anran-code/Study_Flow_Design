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
2. **网络失败不等于失败**。`ApiError.isAmbiguous` 为真时表示结果未知，确认操作要用**原幂等键 + 原请求体**核实，不能生成新键。
3. **未填 / 已确认有空 / 明确无空**是三种不同状态，任何页面都不能合并显示。

## 已知限制

- 草案列表用种子夹具 `group-a-proposal`，因为“列出草案”端点属于李一芃的规划模块，尚未实现。页面已明确标注“种子集成夹具（非算法生成）”。
- 没有证据新增表单，只有核验/撤销核验（后端新增接口已就绪）。
- 未做响应式移动端适配，按桌面 1280+ 设计。
