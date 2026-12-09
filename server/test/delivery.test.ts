import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import type { Action, Card, Repo, Task } from "../../src/contracts.ts";
import { createApp } from "../app.ts";
import { run } from "../process.ts";
import { Store, type StoredTask } from "../store.ts";

const key = "sk-fixture-delivery-key-123456";
const exampleSecret = "sample-secret-value";
const pass =
  'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { label } from "./label.js";\ntest("title is trimmed", () => assert.equal(label("  item  "), "item"));\n';
const broken =
  'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("intentional failure", () => assert.equal(1, 2));\n';
const slow =
  'import { test } from "node:test";\nimport { writeFile } from "node:fs/promises";\ntest("slow check", async () => { await writeFile("check-started", "running"); await new Promise(resolve => setTimeout(resolve, 60000)); });\n';
const card: Card = {
  scope: "新增待办时去掉标题首尾空格。",
  exclusions: "保留标题内部空格。",
  steps: ["保存标题前清理首尾空格"],
  criteria: [
    "输入带首尾空格的标题后只保存正文。",
    "观察已有条目，标题保持原样。",
  ],
  acceptance: [
    { type: "auto", command: "npm test" },
    { type: "manual", steps: "打开列表并检查旧标题。" },
  ],
};
const trimmed = "export const label = (value) => value.trim();\n";
const untrimmed = "export const label = (value) => value;\n";
const structuredQuestions = [
  { type: "single", prompt: "筛选维度", options: ["完成状态", "标题关键字"] },
  { type: "multiple", prompt: "列表状态", options: ["未完成", "已完成"] },
  { type: "open", prompt: "期望的筛选交互", draft: "点击按钮展开，修改后即时生效。" },
];

async function git(cwd: string, ...args: string[]) {
  const result = await run("git", args, { cwd });
  assert.equal(result.code, 0, result.error);
  return result.output.trim();
}

async function fixture(t: TestContext, checkTimeout = 8000, previewPort = 0) {
  const root = await mkdtemp(join(tmpdir(), "delivery-test-"));
  const data = join(root, "data");
  const repo = join(root, "仓库 with spaces");
  await mkdir(repo);
  await git(repo, "-c", "init.templateDir=", "init", "-b", "main");
  await writeFile(
    join(repo, "label.js"),
    untrimmed,
  );
  await writeFile(join(repo, ".env"), "KEY=must-not-reach-model\n");
  await writeFile(
    join(repo, ".gitignore"),
    "check-started\n.env\nnode_modules/\n",
  );
  await writeFile(join(repo, "remove-me.txt"), "legacy record\n");
  await writeFile(
    join(repo, "package.json"),
    '{"type":"module","scripts":{"test":"node --test","start":"node serve.js"}}\n',
  );
  await writeFile(
    join(repo, "serve.js"),
    'import { createServer } from "node:http";\nimport { label } from "./label.js";\n' +
      'createServer((_req, res) => res.end(label("  item  "))).listen(Number(process.env.PORT ?? ' +
      previewPort + '), "127.0.0.1");\n',
  );
  await git(repo, "add", "-A");
  await git(repo, "add", "-f", ".env");
  await git(
    repo,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@localhost",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-m",
    "baseline",
  );
  const original = "export const label = (value) => 'dirty';\n";
  await writeFile(join(repo, "label.js"), original);
  const requestPhases: string[] = [];
  const formatRetries: string[] = [];
  let modelError: unknown;
  const model = createServer(async (req, res) => {
    try {
      assert.equal(req.url, "/chat/completions");
      assert.equal(req.headers.authorization, "Bearer " + key);
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString());
      const context = JSON.parse(input.messages[1].content);
      const { phase, files, title } = context;
      requestPhases.push(phase);
      assert(!input.messages[1].content.includes("must-not-reach-model"));
      assert(!context.inventory.split("\n").includes(".env"));
      let reply;
      if (phase === "clarify") {
        assert(!input.messages[0].content.includes('"kind":"rescope"'));
        if (files["label.js"]) assert(!files["label.js"].includes("'dirty'"));
        const scoped =
          /变更/.test(title) &&
          !context.messages.some((m: { text: string }) =>
            /同意新范围/.test(m.text),
          );
        const needsAnswer =
          title.includes("筛选") &&
          !context.messages.some(
            (m: { role: string; text: string }) =>
              m.role === "user" && m.text === "按完成状态筛选",
          );
        const structured = title.includes("结构化提问");
        const asking = structured && context.messages.filter(
          (m: { role: string }) => m.role === "user",
        ).length === 1;
        if (structured && !asking)
          assert.deepEqual(context.messages.at(-2).questions, structuredQuestions);
        reply = !files["label.js"]
          ? { kind: "read", paths: ["label.js", ".env", "../outside"] }
          : {
              kind: "draft",
              readyToConfirm: !needsAnswer && !asking,
              message: "已整理行为与检查方式。",
              questions: asking
                ? structuredQuestions
                : needsAnswer
                  ? [{
                      type: "single",
                      prompt: "筛选维度",
                      options: ["完成状态", "标题"],
                    }]
                  : [],
              card: title.includes("零条测试")
                ? {
                    ...card,
                    criteria: [
                      "验证直接调用的测试。",
                      "验证 npm 脚本调用的测试。",
                    ],
                    acceptance: [
                      { type: "auto", command: "node --test" },
                      { type: "auto", command: "npm test" },
                    ],
                  }
                : scoped
                  ? { ...card, scope: "尝试将显示标题和保存标题分开处理。" }
                  : card,
            };
        if (reply.kind === "draft" && asking) {
          if (context.formatIssues) assert.match(context.formatIssues, /questions/);
          else reply = { ...reply, questions: [] };
        }
        if (reply.kind === "draft" && title.includes("正文夹带确认")) {
          if (context.formatIssues) {
            assert.match(context.formatIssues, /message.*questions/);
            reply = {
              ...reply,
              readyToConfirm: false,
              questions: [structuredQuestions[2]],
            };
          } else {
            reply = { ...reply, message: "已整理草案。请确认筛选交互。" };
          }
        }
        if (reply.kind === "draft" && title.includes("重复选项")) {
          if (context.formatIssues) {
            assert.match(context.formatIssues, /questions\.0\.options/);
            reply = {
              ...reply,
              readyToConfirm: false,
              questions: [structuredQuestions[0]],
            };
          } else {
            reply = {
              ...reply,
              readyToConfirm: false,
              questions: [{
                ...structuredQuestions[0],
                options: ["完成状态", " 完成状态 "],
              }],
            };
          }
        }
        if (reply.kind === "draft" && title.includes("格式错误")) {
          if (context.formatIssues) formatRetries.push(context.formatIssues);
          if (title.includes("持续")) {
            reply = {
              ...reply,
              readyToConfirm: "fixture-value-not-for-logs",
              card: { ...card, acceptance: [] },
            };
          } else if (!context.formatIssues) {
            reply = { ...reply, kind: "rescope" };
          }
        }
      } else if (phase === "plan") {
        reply = context.card.scope.startsWith("尝试")
          ? { kind: "rescope", reason: "当前数据层没有独立显示标题。", card }
          : {
              kind: "plan",
              summary: "在 label.js 去掉标题首尾空格并增加 Node 测试。",
            };
      } else if (phase === "repair") {
        const failure = context.failures[0];
        const automatic = title.includes("自动检查发现标题问题");
        if (automatic) {
          assert.match(context.text, /首尾空格/);
          assert.equal(failure.type, "auto");
          assert.match(failure.criterion, /^AC-01/);
          assert.equal(failure.command, "npm --ignore-scripts test");
          assert.equal(failure.exitCode, 1);
          assert.equal(failure.reason, "assertion");
          assert.match(failure.output, /title is trimmed/);
        } else {
          assert.match(context.text, /空标题/);
          assert.equal(failure.type, "manual");
          assert.match(failure.criterion, /^AC-02/);
          assert.equal(failure.observation, "空标题的表现与预期不符");
        }
        reply = !files["label.js"]
          ? { kind: "read", paths: ["label.js"] }
          : {
              kind: "implementation",
              summary: "复核反馈已处理。",
              changes: [
                {
                  path: "label.js",
                  content: automatic
                    ? trimmed
                    : 'export const label = (value) => (value ?? "").trim();\n',
                },
              ],
            };
      } else {
        const content = /失败/.test(title)
          ? broken
          : /取消|超时/.test(title)
            ? slow
            : /日志/.test(title)
              ? pass + '\nconsole.log("secret=' + exampleSecret + '");\n'
              : pass;
        reply = {
          kind: "implementation",
          summary: "已实现标题处理及测试。",
          changes: [
            {
              path: "label.js",
              content: title.includes("自动检查发现标题问题") ? untrimmed : trimmed,
            },
            { path: "remove-me.txt", content: null },
          ],
        };
        if (!title.includes("零条测试"))
          reply.changes.push({ path: "label.test.js", content });
        if (title.includes("越界"))
          reply.changes.push({
            path: "../outside.txt",
            content: "never written",
          });
      }
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content:
                    phase === "clarify" &&
                    reply.kind === "draft" &&
                    title.includes("非法 JSON") &&
                    !context.formatIssues
                      ? '{"kind":"draft",}'
                      : JSON.stringify(reply),
                },
              },
            ],
          }),
        );
    } catch (err) {
      modelError = err;
      res.writeHead(500).end();
    }
  });
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  const address = model.address();
  assert(address && typeof address !== "string");
  const agent = {
    endpoint: "http://127.0.0.1:" + address.port,
    model: "fixture",
    key,
    timeout: 3000,
  };
  let app = await createApp({ data, agent, checkTimeout });
  let api = (await app.listen({ host: "127.0.0.1", port: 0 })) + "/api";
  t.after(async () => {
    await app.close();
    model.closeAllConnections();
    await new Promise<void>((done) => model.close(() => done()));
    await rm(root, { recursive: true, force: true });
    if (modelError) throw modelError;
  });
  const request = async (
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ) => {
    const result = await fetch(
      api + path,
      body === undefined
        ? { headers }
        : {
            method: "POST",
            headers: { "Content-Type": "application/json", ...headers },
            body: JSON.stringify(body),
          },
    );
    return { code: result.status, data: await result.json() };
  };
  const action = (id: string, data: Action) =>
    request("/tasks/" + id + "/actions", data);
  const repoInfo: Repo = (await request("/repos/inspect", { path: repo })).data;
  assert.equal(repoInfo.dirty, true);
  const wait = async (id: string, predicate: (task: Task) => boolean) => {
    const until = Date.now() + 14_000;
    let found: Task | undefined;
    while (Date.now() < until) {
      const { data } = await request("/tasks");
      found = (data as Task[]).find((task) => task.id === id);
      if (found && predicate(found)) return found;
      await pause(35);
    }
    throw new Error("等待任务状态超时：" + JSON.stringify(found));
  };
  const create = async (title: string, expectedVersion = 2) => {
    const response = await request("/tasks", { repo: repoInfo, title });
    assert.equal(response.code, 201);
    const draft = await wait(response.data.id, (task) => !task.clarifying);
    assert.equal(draft.version, expectedVersion);
    return draft;
  };
  const start = async (task: Task) => {
    const response = await action(task.id, {
      kind: "confirm",
      version: task.version,
    });
    assert.equal(response.code, 200, JSON.stringify(response.data));
    assert.equal(response.data.status, "running");
  };
  const restart = async () => {
    await app.close();
    app = await createApp({ data, agent, checkTimeout });
    api = (await app.listen({ host: "127.0.0.1", port: 0 })) + "/api";
  };
  return {
    root,
    repo,
    data,
    create,
    action,
    wait,
    start,
    request,
    restart,
    original,
    requestPhases,
    formatRetries,
    api: () => api,
    stop: () => app.close(),
  };
}

test("版本确认、SSE、真实 npm 检查、人工复核和独立复验", async (t) => {
  const f = await fixture(t);
  const forbidden = await f.request("/tasks", undefined, {
    Origin: "https://remote.example",
  });
  assert.equal(forbidden.code, 403);
  assert.equal((await f.request("/repos/inspect", { path: f.root })).code, 422);
  const uncommitted = join(f.root, "empty");
  await mkdir(uncommitted);
  await git(uncommitted, "-c", "init.templateDir=", "init");
  const inspect = await f.request("/repos/inspect", { path: uncommitted });
  assert.match(inspect.data.message, /还没有提交/);
  const task = await f.create("新增时清理首尾空格并检查日志");
  assert.equal(await git(f.repo, "branch", "--list"), "* main");
  assert.equal(await readFile(join(f.repo, "label.js"), "utf8"), f.original);
  assert.equal(
    (await f.action(task.id, { kind: "edit", version: task.version, card }))
      .code,
    200,
  );
  assert.equal(
    (await f.action(task.id, { kind: "confirm", version: task.version })).code,
    409,
  );
  const other = await f.create("另一个任务");
  const [first, duplicate] = await Promise.all([
    f.action(task.id, { kind: "confirm", version: task.version + 1 }),
    f.action(task.id, { kind: "confirm", version: task.version + 1 }),
  ]);
  assert.equal(first.code, 200);
  assert.equal(duplicate.code, 200);
  assert.equal(duplicate.data.started, first.data.started);
  assert.equal(
    (await f.action(other.id, { kind: "confirm", version: other.version }))
      .code,
    409,
  );
  const delivery = await f.wait(task.id, (x) => x.status !== "running");
  assert.equal(delivery.status, "review", JSON.stringify(delivery.logs));
  assert.equal(delivery.approval?.version, task.version + 1);
  assert.deepEqual(delivery.files.map((x) => x.path).sort(), [
    "label.js",
    "label.test.js",
    "remove-me.txt",
  ]);
  assert.match(
    delivery.files.find((file) => file.path === "remove-me.txt")!.diff,
    /deleted file mode/,
  );
  assert.equal(delivery.checks[0].code, 0);
  assert.equal(delivery.checks[0].cwd, delivery.workdir);
  assert.equal(delivery.checks[0].commit, delivery.commit);
  assert.doesNotMatch(delivery.checks[0].output, new RegExp(exampleSecret));
  assert.match(delivery.checks[0].output, /已脱敏/);
  assert.match(delivery.reproduce, new RegExp(delivery.commit));
  assert.equal(
    f.requestPhases.filter((phase) => phase === "implement").length,
    1,
  );
  const blankFailure = await f.action(task.id, {
    kind: "manual",
    criterion: 1,
    pass: false,
  });
  assert.equal(blankFailure.code, 200);
  assert.equal(blankFailure.data.status, "failed");
  assert.equal(blankFailure.data.checks[1].output, "");
  const blankPass = await f.action(task.id, {
    kind: "manual",
    criterion: 1,
    pass: true,
    note: "  ",
  });
  assert.equal(blankPass.code, 200);
  assert.equal(blankPass.data.status, "passed");
  assert.equal(blankPass.data.checks[1].output, "");
  const response = await f.action(task.id, {
    kind: "manual",
    criterion: 1,
    pass: true,
    note: "已核对旧标题。",
  });
  assert.equal(response.data.status, "passed");
  assert.equal(response.data.checks[1].output, "已核对旧标题。");
  assert.equal(response.data.checkHistory.length, 4);
  assert.equal(await git(f.repo, "rev-parse", "HEAD"), task.repo.base);
  assert.equal(await readFile(join(f.repo, "label.js"), "utf8"), f.original);
  assert.equal(await git(delivery.workdir, "status", "--porcelain"), "");
  const review = join(f.root, "review");
  await git(f.repo, "worktree", "add", "--detach", review, delivery.commit);
  assert.equal(
    (await run(process.execPath, ["--test"], { cwd: review })).code,
    0,
  );
  await f.restart();
  const abort = new AbortController();
  try {
    const stream = await fetch(f.api() + "/events", { signal: abort.signal });
    assert.match(
      stream.headers.get("content-type") ?? "",
      /text\/event-stream/,
    );
    const reader = stream.body!.getReader();
    let received = "";
    while (!received.includes('"status":"passed"')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      received += Buffer.from(chunk.value).toString();
    }
    assert.match(received, new RegExp(delivery.commit));
  } finally {
    abort.abort();
  }
});

test("失败真实退出码、修改后重跑、范围变更与写入边界", async (t) => {
  const f = await fixture(t);
  const task = await f.create("安排预期失败的检查");
  await f.start(task);
  const failed = await f.wait(task.id, (x) => x.status === "failed");
  assert.equal(failed.checks[0].reason, "assertion", JSON.stringify(failed));
  assert.equal(failed.checks[0].code, 1);
  assert.match(failed.checks[0].output, /intentional failure/);
  await writeFile(join(failed.workdir, "label.test.js"), pass);
  assert.equal((await f.action(task.id, { kind: "retry" })).code, 200);
  const retried = await f.wait(task.id, (x) => x.status === "review");
  assert.notEqual(retried.commit, failed.commit);
  assert.equal(retried.checkHistory?.length, 2);
  assert.deepEqual(
    retried.checkHistory?.map((item) => item.evidence.status),
    ["fail", "pass"],
  );
  await writeFile(join(retried.workdir, "label.test.js"), broken);
  assert.equal(
    (
      await f.action(task.id, {
        kind: "manual",
        criterion: 1,
        pass: true,
        note: "观察记录",
      })
    ).code,
    409,
  );
  assert.equal(
    (await f.wait(task.id, (x) => x.status === "failed")).checks.length,
    0,
  );

  const changed = await f.create("执行遇到范围变更");
  await f.start(changed);
  const revised = await f.wait(changed.id, (x) => x.status === "draft");
  assert(revised.change?.reason.includes("没有独立"));
  assert.equal(revised.version, changed.version + 1);
  assert.equal(
    (await f.action(changed.id, { kind: "confirm", version: changed.version }))
      .code,
    409,
  );
  await f.start(revised);
  assert.equal(
    (await f.wait(changed.id, (x) => x.status === "review")).checks[0].status,
    "pass",
  );

  const invalid = await f.create("验证越界写入被拒绝");
  const badCard = {
    ...invalid.card,
    acceptance: [
      { type: "auto", command: "node --test && echo bad" },
      invalid.card.acceptance![1],
    ],
  } as Card;
  assert.equal(
    (await f.action(invalid.id, { kind: "edit", card: badCard })).code,
    422,
  );
  await f.start(invalid);
  const rejected = await f.wait(invalid.id, (x) => x.status === "failed");
  assert.equal(rejected.files.length, 0);
  assert.match(rejected.logs.at(-1)!.text, /超出允许/);
});

test("能终止正在运行的检查，并在重启后显示已有差异", async (t) => {
  const f = await fixture(t);
  const task = await f.create("执行后取消长检查");
  await f.start(task);
  await f.wait(task.id, (x) => x.logs.some((log) => log.stage === "运行检查"));
  const deadline = Date.now() + 3500;
  let started = false;
  while (!started && Date.now() < deadline) {
    const task = (await f.request("/tasks")).data[0] as Task;
    started = await readFile(join(task.workdir, "check-started"), "utf8").then(
      () => true,
      () => false,
    );
    if (!started) await pause(30);
  }
  assert(started, "检查进程应实际启动");
  assert.equal((await f.action(task.id, { kind: "cancel" })).code, 200);
  const cancelled = await f.wait(task.id, (x) => x.status === "cancelled");
  assert.equal(cancelled.checks[0].reason, "cancelled");
  assert.equal(cancelled.files.length, 3);
  assert(cancelled.logs.some((log) => log.stage === "正在取消"));
  assert.equal(cancelled.checks.length, 1);
  await f.restart();
  assert.equal(
    (await f.wait(task.id, (x) => x.status === "cancelled")).commit,
    cancelled.commit,
  );
});

test("区分检查超时和服务失去执行进程", async (t) => {
  const f = await fixture(t, 350);
  const task = await f.create("检查超时");
  await f.start(task);
  const timedOut = await f.wait(task.id, (x) => x.status === "failed");
  assert.equal(timedOut.checks[0].reason, "timeout");
  await f.stop();
  const store = new Store(f.data);
  const stuck: StoredTask = store.task(task.id);
  stuck.status = "running";
  store.save(stuck);
  store.close();
  await f.restart();
  const recovered = await f.wait(task.id, (x) => x.status === "interrupted");
  assert.equal(recovered.files.length, 3);
  assert.match(recovered.logs.at(-1)!.text, /服务重新启动/);
});

test("澄清问题未解决时拒绝确认，收到答案后确认最新版", async (t) => {
  const f = await fixture(t);
  const draft = await f.create("给列表加个筛选");
  assert.deepEqual(draft.messages.at(-1)!.questions, [{
    type: "single",
    prompt: "筛选维度",
    options: ["完成状态", "标题"],
  }]);
  const confirm = (version: number) =>
    f.action(draft.id, { kind: "confirm", version });
  assert.equal((await confirm(draft.version)).code, 409);

  const edited = await f.action(draft.id, {
    kind: "edit",
    version: draft.version,
    card: { ...draft.card, exclusions: "保留原数据。" },
  });
  assert.equal(edited.code, 200);
  await f.restart();
  assert.equal((await confirm(edited.data.version)).code, 409);
  assert.equal(await git(f.repo, "branch", "--list"), "* main");

  assert.equal(
    (await f.action(draft.id, { kind: "message", text: "按完成状态筛选" })).code,
    200,
  );
  const ready = await f.wait(draft.id, (task) => !task.clarifying);
  assert.equal(ready.readyToConfirm, true);
  assert.equal((await confirm(edited.data.version)).code, 409);
  await f.start(ready);
  await f.wait(draft.id, (task) => task.status === "review");
});

test("澄清回复结构有误时记录字段并自动修复一次", async (t) => {
  const f = await fixture(t);
  const recovered = await f.create("首次格式错误");
  assert.equal(recovered.readyToConfirm, true);
  assert(recovered.logs.some((log) => /正在重试。kind/.test(log.text)));

  const failed = await f.create("持续格式错误", 1);
  assert.equal(failed.status, "draft");
  assert.equal(failed.readyToConfirm, false);
  assert.equal(failed.workdir, "");
  assert.match(failed.messages.at(-1)!.text, /readyToConfirm.*card\.acceptance/);
  assert.doesNotMatch(JSON.stringify(failed), /fixture-value-not-for-logs/);
  assert.equal(f.formatRetries.length, 2);
  assert.match(f.formatRetries[0], /kind/);
  assert.match(f.formatRetries[1], /readyToConfirm.*card\.acceptance/);
});

test("澄清回复会修复非法 JSON、正文夹带确认和重复选项", async (t) => {
  const f = await fixture(t);
  const invalidJson = await f.create("非法 JSON");
  assert.equal(invalidJson.readyToConfirm, true);
  assert.equal(
    invalidJson.logs.filter((log) => /正在重试。.*JSON/.test(log.text)).length,
    1,
  );

  const hiddenQuestion = await f.create("正文夹带确认");
  assert.equal(hiddenQuestion.readyToConfirm, false);
  assert.equal(hiddenQuestion.messages.at(-1)?.text, "已整理行为与检查方式。");
  assert.deepEqual(hiddenQuestion.messages.at(-1)?.questions, [structuredQuestions[2]]);

  const duplicate = await f.create("重复选项");
  assert.equal(duplicate.readyToConfirm, false);
  assert.deepEqual(duplicate.messages.at(-1)?.questions, [structuredQuestions[0]]);
});

test("结构化澄清保留各类问题和草案，并在下一轮读取原题", async (t) => {
  const f = await fixture(t);
  const task = await f.create("结构化提问");
  assert.equal(task.readyToConfirm, false);
  assert.deepEqual(task.messages.at(-1)?.questions, structuredQuestions);
  assert(task.logs.some((entry) => /正在重试。questions/.test(entry.text)));
  const next = await f.action(task.id, {
    kind: "message",
    text: "1. A. 完成状态\n2. A. 未完成、B. 已完成\n3. B. 其他方案：修改后点击应用。",
  });
  assert.equal(next.code, 200);
  const ready = await f.wait(task.id, (state) => !state.clarifying);
  assert.equal(ready.readyToConfirm, true);
  assert.deepEqual(ready.messages.at(-1)?.questions, []);
  assert.deepEqual(ready.messages[1].questions, structuredQuestions);
});

test("交付预览拒绝旧服务并绑定提交，人工失败可交给 Agent 修复后重验", async (t) => {
  const old = createServer((_req, res) => res.end("old preview"));
  old.listen(0, "127.0.0.1");
  await once(old, "listening");
  t.after(() => {
    old.closeAllConnections();
    old.close();
  });
  const address = old.address();
  assert(address && typeof address !== "string");
  const { port } = address;
  const f = await fixture(t, 8000, port);
  const draft = await f.create("预览与修复联调");
  const manual = card.acceptance![1];
  assert.equal(manual.type, "manual");
  const edit = await f.action(draft.id, {
    kind: "edit",
    version: draft.version,
    card: { ...card, preview: { port } },
  });
  assert.equal(edit.code, 200);
  await f.start(edit.data);
  const delivery = await f.wait(draft.id, (task) => task.status === "review");
  assert.equal(delivery.retryMode, "verify");
  assert.equal(delivery.preview?.commit, delivery.commit);
  assert(delivery.preview?.commands.includes(delivery.commit));
  assert(delivery.preview.commands.includes(delivery.workdir));
  const start = (commit: string) => f.action(draft.id, { kind: "start-preview", commit });
  const conflict = await start(delivery.commit);
  assert.equal(conflict.code, 409);
  assert.match(conflict.data.message, /占用/);
  assert.equal(await (await fetch("http://127.0.0.1:" + port)).text(), "old preview");
  await new Promise<void>((resolve) => {
    old.close(() => resolve());
    old.closeAllConnections();
  });
  const preview = await start(delivery.commit);
  assert.equal(preview.code, 200, JSON.stringify(preview.data));
  assert.equal(await (await fetch(preview.data.preview.url)).text(), "item");
  const repair = (commit: string) =>
    f.action(draft.id, { kind: "repair", commit, text: "修复空标题的行为" });
  assert.equal((await repair(delivery.commit)).code, 409);
  const fail = await f.action(draft.id, {
    kind: "manual",
    criterion: 1,
    pass: false,
    note: "空标题的表现与预期不符",
  });
  assert.equal(fail.code, 200);
  assert.equal((await repair(draft.repo.base)).code, 409);
  const started = await repair(delivery.commit);
  assert.equal(started.code, 200);
  assert.equal(started.data.repair.state, "running");
  const repaired = await f.wait(draft.id, (task) => task.status !== "running");
  assert.equal(repaired.repair?.state, "completed", JSON.stringify(repaired.logs));
  assert.notEqual(repaired.commit, delivery.commit);
  assert.equal(repaired.version, delivery.version);
  assert.equal(repaired.checks[0].status, "pass");
  assert.equal(repaired.checks[1].status, "pending");
  assert.equal(repaired.checks[0].commit, repaired.commit);
  assert(repaired.checkHistory?.some((item) =>
    item.evidence.commit === delivery.commit && item.evidence.output === "空标题的表现与预期不符"));
  assert.equal(repaired.preview?.url, undefined);
  await assert.rejects(fetch(preview.data.preview.url));
  assert.equal((await start(delivery.commit)).code, 409);
  assert.equal((await start(repaired.commit)).code, 200);
  assert.equal(await readFile(join(f.repo, "label.js"), "utf8"), f.original);
});

test("自动验收失败后，Agent 根据日志修复实现并保留原用例", async (t) => {
  const f = await fixture(t);
  const task = await f.create("自动检查发现标题问题");
  await f.start(task);
  const failed = await f.wait(task.id, (state) => state.status === "failed");
  assert.equal(failed.checks[0].reason, "assertion");
  assert.equal(failed.checks[1].status, "pending");
  const before = await readFile(join(failed.workdir, "label.test.js"), "utf8");
  const request = await f.action(task.id, {
    kind: "repair",
    commit: failed.commit,
    text: "新增时仍保留了标题首尾空格，请修复实现。",
  });
  assert.equal(request.code, 200, JSON.stringify(request.data));
  const repaired = await f.wait(task.id, (state) => state.status !== "running");
  assert.equal(repaired.repair?.state, "completed", JSON.stringify(repaired.logs));
  assert.notEqual(repaired.commit, failed.commit);
  assert.equal(repaired.checks[0].status, "pass");
  assert.equal(await readFile(join(repaired.workdir, "label.test.js"), "utf8"), before);
  assert(repaired.checkHistory?.some((item) =>
    item.evidence.commit === failed.commit && item.evidence.status === "fail",
  ));
});

test("支持 PORT 的交付预览使用独立端口，并能关闭", async (t) => {
  const f = await fixture(t);
  const draft = await f.create("独立端口预览");
  const edit = await f.action(draft.id, {
    kind: "edit",
    version: draft.version,
    card: { ...card, preview: { portEnv: "PORT" } },
  });
  await f.start(edit.data);
  const delivery = await f.wait(draft.id, (task) => task.status === "review");
  const opened = await f.action(draft.id, { kind: "start-preview", commit: delivery.commit });
  assert.equal(opened.code, 200, JSON.stringify(opened.data));
  assert.match(opened.data.preview.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(await (await fetch(opened.data.preview.url)).text(), "item");
  const stopped = await f.action(draft.id, { kind: "stop-preview" });
  assert.equal(stopped.code, 200);
  assert.equal(stopped.data.preview.url, undefined);
  await assert.rejects(fetch(opened.data.preview.url));
});

test("Node 直接运行和通过 npm 运行零条测试都不能通过验收", async (t) => {
  const f = await fixture(t);
  const task = await f.create("检查零条测试");
  await f.start(task);
  const empty = await f.wait(task.id, (state) => state.status !== "running");
  assert.equal(empty.status, "failed");
  assert.equal(empty.checks.length, 2);
  for (const check of empty.checks) {
    assert.equal(check.code, 0);
    assert.equal(check.reason, "no-tests");
    assert.match(check.output, /# tests 0/);
  }

  await f.stop();
  const store = new Store(f.data);
  const legacy = store.task(task.id);
  legacy.status = "passed";
  const legacyChecks = [
    ...legacy.checks,
    ...legacy.checkHistory!.map((entry) => entry.evidence),
  ];
  for (const check of legacyChecks) {
    check.status = "pass";
    delete check.reason;
  }
  store.save(legacy);
  store.close();
  await f.restart();
  const corrected = await f.wait(task.id, (state) => state.status === "failed");
  assert(corrected.checks.every((check) => check.reason === "no-tests"));
  assert(
    corrected.checkHistory?.every((entry) => entry.evidence.reason === "no-tests"),
  );

  await writeFile(join(empty.workdir, "label.test.js"), pass);
  assert.equal((await f.action(task.id, { kind: "retry" })).code, 200);
  const retried = await f.wait(task.id, (state) => state.status !== "running");
  assert.equal(retried.status, "passed");
  assert.deepEqual(retried.checks.map((check) => check.status), ["pass", "pass"]);
});
