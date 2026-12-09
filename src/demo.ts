import type { Task, Repo, Gateway, Action, Card } from "./contracts";

const key = "delivery-desk.tasks.v1";
const now = () => Date.now();
const base = "a4c9f1230db53721342fe35aa51ac010842b2459";
const head = "d53b204b35d5c857ed298896c06c4de95c0f7719";
const repo: Repo = {
  name: "todo-app",
  path: "D:/projects/todo-app",
  branch: "main",
  base,
  dirty: false,
};
const filterCard: Card = {
  scope: "为待办列表增加状态筛选，默认展示全部待办。",
  exclusions: "不调整存储结构，不保存上次筛选状态。",
  verification: "准备包含两种状态的待办数据，运行筛选行为测试并核对可见条目。",
  steps: ["添加状态筛选控件", "根据选中状态更新列表", "补充筛选行为测试"],
  criteria: [
    "默认展示全部待办事项",
    "可切换全部、未完成和已完成",
    "无匹配项时显示空状态",
  ],
};
function draft(id: string, title: string, r: Repo): Task {
  const at = now();
  return {
    id,
    title,
    repo: r,
    version: 1,
    updated: at,
    status: "draft",
    readyToConfirm: false,
    model: "演示执行器",
    card: {
      scope: title,
      exclusions: "仅处理当前需求涉及的行为。",
      verification: "运行与约定行为对应的项目测试，记录输入、预期和实际输出。",
      steps: ["定位相关入口", "实现约定行为", "补充验收检查"],
      criteria: ["按需求描述操作，记录可观察的结果"],
    },
    messages: [
      { role: "user", text: title, at },
      {
        role: "assistant",
        text: "已整理初步需求卡。",
        questions: [{
          type: "open",
          prompt: "这项需求按什么结果验收？",
          draft: "按需求描述操作，记录可观察的结果。",
        }],
        at,
      },
    ],
    logs: [],
    checks: [],
    files: [],
    commit: "",
    reproduce: "",
    workdir: "",
  };
}
function seeds() {
  const t = draft("TK-024", "给待办列表加状态筛选", repo);
  t.card = structuredClone(filterCard);
  t.readyToConfirm = true;
  t.messages = [
    { role: "user", text: "给待办列表加个筛选。", at: now() - 180000 },
    {
      role: "assistant",
      text: "列表里已经有完成状态。",
      questions: [{
        type: "single",
        prompt: "列表按什么条件筛选？",
        options: ["按完成状态筛选", "按标题搜索"],
      }],
      at: now() - 120000,
    },
    {
      role: "user",
      text: "按完成状态筛选，刷新后回到全部。",
      at: now() - 60000,
    },
    {
      role: "assistant",
      text: "已整理到右侧需求卡。请核对筛选范围和验收标准，确认后就可以开始执行。",
      questions: [],
      at: now(),
    },
  ];
  const p = draft("TK-023", "清理标题首尾空格", repo);
  p.card.criteria = ["输入带空格的标题后保存，标题首尾空格已移除"];
  p.started = now() - 3600000;
  finish(p);
  p.updated = p.started;
  return [t, p];
}
function read(): Task[] {
  const raw = localStorage.getItem(key);
  if (raw) {
    const tasks: Task[] = JSON.parse(raw);
    for (const t of tasks) {
      t.readyToConfirm ??=
        t.id === "TK-024" ||
        t.messages.filter((m) => m.role === "user").length > 1;
    }
    return tasks;
  }
  const data = seeds();
  save(data);
  return data;
}
function save(tasks: Task[]) {
  localStorage.setItem(key, JSON.stringify(tasks));
}
function diff(t: Task) {
  const filter = t.id === "TK-024",
    trim = t.id === "TK-023";
  return [
    {
      path: filter
        ? "src/TodoList.tsx"
        : trim
          ? "src/title.ts"
          : "demo/requirement.txt",
      diff: filter
        ? '@@ TodoList @@\n-  const visible = todos\n+  const visible = todos.filter(todo =>\n+    status === "all" || todo.done === (status === "done")\n+  )'
        : trim
          ? "@@ normalizeTitle @@\n-  return title\n+  return title.trim()"
          : "@@ 需求记录 · 示例差异 @@\n+ " + t.title.replaceAll("\n", " "),
    },
  ];
}
function finish(t: Task) {
  const fail = !!t.simulatedFailure;
  t.workdir = t.repo.path + "-worktrees/" + t.id;
  t.commit = head;
  t.files = diff(t);
  t.checks = t.card.criteria.map((_, i) => ({
    criterion: i,
    type: "auto",
    status: fail && i === 0 ? "fail" : "pass",
    command: "npm test",
    output: (fail && i === 0 ? "FAIL " : "PASS ") + t.card.criteria[i],
    code: fail && i === 0 ? 1 : 0,
    ms: 218 + i * 18,
  }));
  t.status = fail ? "failed" : "passed";
  t.reproduce =
    'git worktree add --detach "../review-' +
    t.id +
    '" ' +
    head +
    '\ncd "../review-' +
    t.id +
    '"\nnpm ci\nnpm test';
}
const stages = [
  ["设计实现", "读取相关入口，按需求卡定位改动范围。"],
  ["实现方案", "先定位行为入口，再修改实现并检查对应验收项。"],
  ["修改文件", "已生成示例文件差异。"],
  ["运行检查", "在任务工作树中运行约定检查。"],
  ["交付审阅", "已整理示例检查记录和交付差异。"],
];
function tick(t: Task) {
  if (t.status !== "running" || !t.started) return;
  const count = Math.min(
    stages.length,
    Math.floor((now() - t.started) / 1800) + 1,
  );
  const done = t.logs.filter((l) => l.at >= t.started!).length;
  for (let i = done; i < count; i++) {
    const [stage, text] = stages[i];
    t.logs.push({ stage, text, at: t.started + i * 1800 });
    if (i === 2) t.files = diff(t);
    if (i === 4) finish(t);
    t.updated = t.started + i * 1800;
  }
}
function change(t: Task, a: Action, tasks: Task[]) {
  if (a.kind === "confirm" && (a.version !== t.version || t.status !== "draft"))
    throw Error("需求版本或状态已更新，请刷新后确认。");
  if (a.kind === "confirm" && !t.readyToConfirm)
    throw Error("请先补充说明，完成需求澄清。");
  if (a.kind === "message" || a.kind === "edit") {
    if (t.status !== "draft") throw Error("仅可修改待确认的需求。");
    if (a.kind === "edit") t.card = a.card;
    else {
      t.messages.push(
        { role: "user", text: a.text, at: now() },
        {
          role: "assistant",
          text: "已将补充说明加入需求范围。你可以编辑需求卡，把预期结果写入验收标准。",
          questions: [],
          at: now(),
        },
      );
      t.card.scope += "\n" + a.text;
      t.readyToConfirm = true;
    }
    t.version++;
  } else if (a.kind === "confirm" || a.kind === "retry") {
    if (
      a.kind === "retry" &&
      !["failed", "interrupted", "cancelled"].includes(t.status)
    )
      throw Error("当前任务无法重试。");
    if (tasks.some((x) => x.status === "running"))
      throw Error("请先完成或取消正在执行的任务。");
    t.status = "running";
    t.started = now();
    t.workdir = t.repo.path + "-worktrees/" + t.id;
    t.simulatedFailure = a.kind === "confirm" && !!a.simulateFailure;
    t.checks.forEach((c) =>
      t.logs.push({
        at: t.started! - 1,
        stage: "上次验收",
        text: c.output + " · exit " + c.code,
      }),
    );
    t.checks = [];
    t.commit = "";
    t.reproduce = "";
    tick(t);
  } else if (a.kind === "cancel" && t.status === "running") {
    t.status = "cancelled";
    t.logs.push({
      stage: "已取消",
      text: "用户取消执行，已保留现有记录。",
      at: now(),
    });
  }
  t.updated = now();
}
export const demo: Gateway = {
  async list() {
    const ts = read();
    ts.forEach(tick);
    save(ts);
    return ts;
  },
  async inspect(path) {
    if (!/^(?:[A-Za-z]:[\\/]|\/)/.test(path))
      throw Error("请输入绝对路径，例如 D:/projects/todo-app");
    return {
      ...repo,
      path,
      name:
        path
          .replace(/[\\/]+$/, "")
          .split(/[\\/]/)
          .pop() || "repository",
    };
  },
  async create(r, title) {
    const ts = read();
    const n = Math.max(24, ...ts.map((t) => Number(t.id.slice(3)) || 0)) + 1;
    const t = draft("TK-" + String(n).padStart(3, "0"), title, r);
    ts.unshift(t);
    save(ts);
    return t;
  },
  async act(id, a) {
    const ts = read();
    const t = ts.find((t) => t.id === id);
    if (!t) throw Error("任务不存在");
    change(t, a, ts);
    save(ts);
    return t;
  },
  subscribe(update, error) {
    const id = setInterval(() => {
      try {
        const ts = read();
        let changed = false;
        for (const t of ts) {
          const size = t.logs.length;
          tick(t);
          if (t.logs.length !== size) {
            changed = true;
            update(t);
          }
        }
        if (changed) save(ts);
      } catch {
        error("演示记录读取失败。");
      }
    }, 600);
    return () => clearInterval(id);
  },
};
