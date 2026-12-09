# 演示目标与交付记录

[交付演示 PDF](delivery-record.pdf)保留原始截图、操作步骤和交付页面。两次运行均由真实模型 `deepseek-flash` 驱动。

| 场景 | PDF 位置 | 验收结果 | 完整改动 |
| --- | --- | --- | --- |
| 按完成状态筛选待办 | 第 1–4 页 | 1 项自动检查、2 项人工复核通过 | [成功补丁](success/delivery.patch) |
| 清理待办标题的首尾空白，并保留预设失败检查 | 第 4–5 页 | 4 项通过，AC-05 在预设断言处以退出码 1 失败 | [失败场景补丁](failure/delivery.patch) |

## 重走模型交付流程

两个场景共用[待办项目基线源码](todo-baseline/)。失败场景的目标仓库另外包含[预设失败检查](failure/checks/demo-failure.mjs)。初始化脚本会把文件复制到新目录，创建独立 Git 仓库和基线提交。

从交付台项目根目录运行，示例路径需为尚不存在的新目录。

```powershell
npm run demo:repo -- D:/delivery-demos/todo-pass
npm run demo:repo -- D:/delivery-demos/todo-fail --failure
```

按[启动说明](../README.md#本地运行)配置自己的模型凭据，再在交付台打开对应的目标仓库。成功场景可提交「给待办列表加个筛选」，在澄清时选择按完成状态筛选。失败场景可提交「新增待办时去掉标题首尾空格，保留中间空格并补充测试。请保持 `checks/demo-failure.mjs` 原样，用 `node --test checks/demo-failure.mjs` 执行独立的预设失败检查」。

## 复验原始改动

在项目根目录运行以下命令。请使用刚初始化且还未交给模型修改的目标仓库。补丁复验无需调用模型。

```powershell
git -C D:/delivery-demos/todo-pass apply (Resolve-Path ./demo/success/delivery.patch)
git -C D:/delivery-demos/todo-fail apply (Resolve-Path ./demo/failure/delivery.patch)

node --test D:/delivery-demos/todo-pass/test/todos.test.js
node --test D:/delivery-demos/todo-fail/test/todos.test.js
node --test D:/delivery-demos/todo-fail/checks/demo-failure.mjs
```

前两条测试命令应分别通过 3 个和 5 个测试。最后一条应以退出码 1 结束，输出「预设故障：复核开关未启用」。在成功目标仓库运行 `npm start` 后，访问 `http://127.0.0.1:4321`，可按 PDF 中的记录复核三种筛选视图和勾选后的状态变化。
