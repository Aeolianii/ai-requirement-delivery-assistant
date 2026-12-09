# 交付台

在本机选择 Git 仓库，确认需求后由交付助手在独立工作树中实现。交付页提供提交号、文件差异、验收证据和复验命令。任务与历史保存在 SQLite 中。

- [交付记录.pdf（含成功和失败场景）](demo/交付记录.pdf)
- [简要说明.pdf](简要说明.pdf)
- [演示目标仓库与复验方式](demo/README.md)
- [关键设计、局限与人工验证](DESIGN.md)

## 本地运行

需要 Node.js 22.17+、npm 和 Git。将 `.env.example` 复制为 `.env` 并填入后端模型凭据，再执行：

```powershell
npm ci
npm run build
npm start
```

打开 [http://127.0.0.1:8000](http://127.0.0.1:8000)。开发前端时，保持 `npm start` 运行，并在另一个终端运行 `npm run dev`，访问 [http://127.0.0.1:5173](http://127.0.0.1:5173)。要预览浏览器模拟器，运行 `npm run dev:demo`。

默认模型为 DeepSeek 的 `deepseek-flash`。也可为支持 Chat Completions JSON 输出的服务设置 `DELIVERY_MODEL_BASE_URL` 和 `DELIVERY_MODEL_NAME`。服务启动后可查看任务历史。模型澄清和实现需要可用的 `DELIVERY_MODEL_KEY`。模型会接收需求和选定仓库内相关的已提交源码，执行期间还可读取本任务工作树的源码快照。环境文件、常见凭据路径和 Git 链接不进入模型上下文。日志会屏蔽已配置的密钥和常见凭据格式。

SQLite 与工作树默认保存到项目同级的 `.delivery-desk`，可用 `DELIVERY_DATA_DIR` 指定仓库外的目录。服务只监听 `127.0.0.1`。改用其他端口时，前端开发可设置 `.env.local` 的 `VITE_API_BASE=http://127.0.0.1:<端口>/api`；额外的开发页来源需配置 `DELIVERY_WEB_ORIGINS`。

## 检查和复验

- 助手只在任务工作树写入经过路径校验的普通文件。模型通过结构化结果提出修改，无法直接调用终端。
- 自动检查支持 `node --test [测试文件 ...]`、`npm test` 及 `npm run <基准已有脚本>`。Node 测试报告显示零条测试时，检查判为失败。npm 检查跳过生命周期前后置脚本。需求卡可以约定先运行 `npm ci --ignore-scripts`。其他检查填写人工操作和预期。
- 自动检查会运行本地仓库的测试或脚本，使用服务账号的本机权限。只选择可信仓库，并在确认前核对命令与模型服务。
- 检查记录绑定完整提交号。检查之后如果修改待验收文件，可在任务工作树修复后重跑。失败和取消的任务保留可采集的差异和日志。交付提交位于本地 `delivery/<任务 ID>` 分支，由用户决定如何合入。
- 人工验收页提供与交付提交关联的启动指引。基准包含 `npm start` 且脚本保持一致的 Node 项目可由交付台启动和停止预览。固定端口被占用时会提示冲突。确认卡约定项目读取 `PORT` 时会分配独立本地端口。
- 「重新验收」用当前工作树重跑检查。自动验收或人工复核失败后可打开「让 Agent 修复」，补充实际现象和预期。助手结合当前提交的失败日志或人工观察修改代码，保存新提交并重跑自动检查，人工项回到待复核。

## 演示与联调

```powershell
npm run demo:repo -- D:/projects/delivery-todo-demo
npm run test:server
```

脚本在新的目录创建独立待办仓库。追加 `--failure` 可生成带预设失败断言的目标仓库。两种场景的原始验收记录、需求示例和重放命令见[演示说明](demo/README.md)。

后端联调测试使用本机的模拟模型服务和真实 Git 仓库、SQLite 与检查进程，覆盖版本确认、重复请求、SSE、原工作区保护、检查失败与重跑、范围重新确认、取消和中断恢复。

## HTTP 接口

| 方法和路径 | 请求 | 成功响应 |
| --- | --- | --- |
| GET /api/tasks | 无 | 按更新时间排序的 Task[] |
| POST /api/repos/inspect | {path} | Git 仓库绝对路径、分支、基准提交、工作区状态 |
| POST /api/tasks | {repo,title} | 新建 Task，澄清结果通过 SSE 更新 |
| POST /api/tasks/:id/actions | Action | 操作后的 Task |
| GET /api/events | EventSource | 每条 message 的 data 为完整 Task JSON，重连时补发最新快照 |

前后端复用 [TypeScript 契约](src/contracts.ts)。HTTP 错误返回 `{"message":"可操作的错误说明"}`。
