import {
  useEffect,
  useState,
  useRef,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createRoot } from "react-dom/client";
import {
  Layers3,
  LayoutDashboard,
  History,
  Plus,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  ChevronRight,
  MessageSquareText,
  FileCheck2,
  Workflow,
  Code2,
  ListChecks,
  LoaderCircle,
  ArrowRight,
  PanelLeft,
  Check,
  Minus,
  ShieldCheck,
  Box,
  Search,
  X,
  AlertCircle,
} from "lucide-react";
import { api, demoMode } from "./api";
import type { Acceptance, Action, Repo, Task, Status } from "./contracts";
import { AgentChat, timeOf } from "./AgentChat";
import { stageOf, Spec, Plan, Run, Checks, Review } from "./StageViews";
import "./style.css";
const names: Record<Status, string> = {
  draft: "待确认",
  running: "执行中",
  passed: "验收通过",
  failed: "检查失败",
  cancelled: "已取消",
  review: "待复核",
  interrupted: "已中断",
};
const stages = [
  { label: "需求澄清", icon: MessageSquareText },
  { label: "方案设计", icon: Workflow },
  { label: "代码实现", icon: Code2 },
  { label: "自动验收", icon: ListChecks },
  { label: "交付审阅", icon: FileCheck2 },
];
const workspaceKey = demoMode
  ? "delivery-desk.demo-repo"
  : "delivery-desk.repo";
const recentReposKey = workspaceKey + ".recent";
type RecentRepo = Pick<Repo, "path" | "name">;

function recentRepositories(repos: RecentRepo[]): RecentRepo[] {
  const unique = new Map<string, RecentRepo>();
  for (const { path, name } of repos) {
    if (!unique.has(path)) unique.set(path, { path, name });
    if (unique.size === 6) break;
  }
  return [...unique.values()];
}

function savedRecentRepositories(): RecentRepo[] {
  try {
    const entries: unknown = JSON.parse(
      localStorage.getItem(recentReposKey) ?? "[]",
    );
    if (Array.isArray(entries)) {
      return entries.filter(
        (repo): repo is RecentRepo =>
          typeof repo?.path === "string" && typeof repo.name === "string",
      );
    }
  } catch {
    // Repository switching still works when browser storage is unavailable.
  }
  return [];
}

function savedWorkspace(): Repo | undefined {
  try {
    const repo: Partial<Repo> | null = JSON.parse(
      localStorage.getItem(workspaceKey) ?? "null",
    );
    if (
      repo &&
      typeof repo.path === "string" &&
      typeof repo.name === "string" &&
      typeof repo.branch === "string" &&
      typeof repo.base === "string" &&
      typeof repo.dirty === "boolean"
    )
      return repo as Repo;
  } catch {
    // Workspace selection still works when browser storage is unavailable.
  }
}

const repoStatus = (repo: Repo) =>
  repo.dirty ? "存在未提交改动" : "工作区干净";

function stepAppearance(index: number, current: number, status: Status) {
  if (index < current)
    return { tone: "complete", description: "已完成", mark: Check };
  if (index > current)
    return { tone: "pending", description: "未开始", mark: stages[index].icon };
  if (status === "failed" || status === "interrupted")
    return { tone: "failed", description: names[status], mark: X };
  if (status === "cancelled")
    return { tone: "stopped", description: names[status], mark: Minus };
  const description =
    status === "passed"
      ? "可审阅"
      : status === "running"
        ? "进行中"
        : names[status];
  return { tone: "current", description, mark: stages[index].icon };
}
function Badge({ status }: { status: Status }) {
  return (
    <span className={"badge " + status}>
      <i />
      {names[status]}
    </span>
  );
}
function Modal({
  title,
  onClose,
  children,
  initialFocus,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  initialFocus?: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
    initialFocus?.current?.focus();
  }, [initialFocus]);
  return (
    <dialog ref={ref} onCancel={onClose}>
      <header>
        <h2>{title}</h2>
        <button className="icon" aria-label="关闭" onClick={onClose}>
          <X />
        </button>
      </header>
      {children}
    </dialog>
  );
}
function NewTask({
  initialPath,
  workspaceRepo,
  openOnly = false,
  onClose,
  onOpen,
  onNew,
}: {
  initialPath: string;
  workspaceRepo?: Repo;
  openOnly?: boolean;
  onClose: () => void;
  onOpen: (repo: Repo) => void;
  onNew: (t: Task) => void;
}) {
  const [path, setPath] = useState(initialPath),
    [title, setTitle] = useState(""),
    [repo, setRepo] = useState<Repo>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const requestField = useRef<HTMLTextAreaElement>(null);
  const closed = useRef(false);
  const request = title.trim();
  const submitDisabled = busy || (workspaceRepo ? !request : !path.trim());
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitDisabled) return;
    if (!workspaceRepo && repo && !request) {
      onOpen(repo);
      return;
    }
    setError("");
    setBusy(true);
    try {
      if (openOnly) {
        const inspected = await api.inspect(path.trim());
        if (!closed.current) onOpen(inspected);
      } else if (workspaceRepo) {
        const currentRepo = await api.inspect(workspaceRepo.path);
        onNew(await api.create(currentRepo, request));
      } else if (!repo) setRepo(await api.inspect(path.trim()));
      else onNew(await api.create(repo, request));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={openOnly ? "打开仓库" : "新建交付任务"}
      onClose={() => {
        closed.current = true;
        onClose();
      }}
      initialFocus={workspaceRepo ? requestField : undefined}
    >
      <form onSubmit={submit}>
        {!workspaceRepo && (
          <label>
            本地 Git 仓库
            <input
              autoFocus
              required
              disabled={busy}
              value={path}
              placeholder="D:/projects/my-app"
              onChange={(e) => {
                setPath(e.target.value);
                setRepo(undefined);
              }}
            />
          </label>
        )}
        {repo && (
          <p className="note">
            <FolderGit2 size={15} /> {repo.name} · {repo.branch} ·{" "}
            {repo.base.slice(0, 7)} · {repoStatus(repo)}
          </p>
        )}
        {!openOnly && (
          <label>
            {workspaceRepo ? "需求描述" : "需求描述（可选）"}
            <textarea
              ref={requestField}
              required={!!workspaceRepo}
              disabled={busy}
              maxLength={800}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="希望在这个仓库里实现什么？"
            />
          </label>
        )}
        {demoMode && !workspaceRepo && (
          <p className="muted">演示模式使用示例仓库信息，不读取本机目录。</p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="repoActions">
          {repo && request && (
            <button type="button" disabled={busy} onClick={() => onOpen(repo)}>
              进入仓库
            </button>
          )}
          <button className="primary" disabled={submitDisabled}>
            {busy
              ? "处理中…"
              : openOnly
                ? "打开仓库"
                : workspaceRepo
                  ? "提交需求"
                  : !repo
                    ? "查看仓库信息"
                    : request
                      ? "创建任务"
                      : "进入仓库"}
            <ArrowRight />
          </button>
        </div>
      </form>
    </Modal>
  );
}
function RepairDialog({
  task,
  act,
  busy,
  error,
  onClose,
  onReturn,
}: {
  task: Task;
  act: (a: Action) => Promise<boolean>;
  busy: boolean;
  error: string;
  onClose: () => void;
  onReturn: () => void;
}) {
  const [text, setText] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [sending, setSending] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const repair = submitted ? task.repair : undefined;
  const running = sending || repair?.state === "running";
  const finished = repair && repair.state !== "running";
  return (
    <Modal title="让 Agent 修复" onClose={onClose} initialFocus={field}>
      <form onSubmit={async (e) => {
        e.preventDefault();
        if (!text.trim() || busy || running || finished) return;
        setSending(true);
        try {
          if (await act({ kind: "repair", commit: task.commit, text: text.trim() }))
            setSubmitted(true);
        } finally {
          setSending(false);
        }
      }}>
        {finished ? (
          <>
            <p role={repair.state === "failed" ? "alert" : "status"}>
              {repair.state === "completed"
                ? "修复完成，已重新运行验收。"
                : repair.message || "本次修复未完成。"}
            </p>
            {task.commit && <p>交付提交 · <code>{task.commit.slice(0, 12)}</code></p>}
            {repair.state === "completed" && repair.message && <p>{repair.message}</p>}
            <button type="button" className="primary" onClick={onReturn}>返回验收</button>
          </>
        ) : (
          <>
            <label>
              问题描述
              <textarea ref={field} required maxLength={2400} rows={4}
                value={text} disabled={running}
                onChange={(e) => setText(e.target.value)}
                placeholder="描述复现步骤、实际现象和预期结果"
              />
            </label>
            <p className="muted">Agent 会结合当前交付版本的失败项和观察记录进行修复。</p>
            {error && <p role="alert">{error}</p>}
            <button className="primary" disabled={busy || running || !text.trim()}>
              {running && <LoaderCircle size={16} className="spin" />}
              {running ? "修复中…" : "修复"}
            </button>
          </>
        )}
      </form>
    </Modal>
  );
}

function TaskRow({
  task,
  select,
}: {
  task: Task;
  select: (task: Task) => void;
}) {
  return (
    <button className="historyRow" onClick={() => select(task)}>
      <code title={task.id}>
        {task.id.length > 15 ? task.id.slice(0, 11) : task.id}
      </code>
      <strong>{task.title}</strong>
      <Badge status={task.status} />
      <ChevronRight size={16} />
    </button>
  );
}

function Workspace({
  repo,
  tasks,
  select,
  create,
  ready,
}: {
  repo: Repo;
  tasks: Task[];
  select: (task: Task) => void;
  create: () => void;
  ready: boolean;
}) {
  return (
    <div className="desk">
      <header className="taskHeading">
        <div className="headingRow">
          <h1>{repo.name}</h1>
          <button onClick={create}>
            <Plus size={16} /> 新建交付任务
          </button>
        </div>
        <div className="repoMeta">
          <span>
            <FolderGit2 /> {repo.path}
          </span>
          <span>
            <GitBranch /> {repo.branch}
          </span>
          <span title={repo.base}>
            <GitCommitHorizontal /> {repo.base.slice(0, 7)}
          </span>
          <span>{repoStatus(repo)}</span>
        </div>
      </header>
      <section className="panel">
        <header className="paneTitle">
          <History />
          <h2>该仓库的任务</h2>
        </header>
        {tasks.map((task) => (
          <TaskRow key={task.id} task={task} select={select} />
        ))}
        {!tasks.length && (
          <p className="content">
            {ready ? "此仓库还没有交付任务。" : "正在读取任务…"}
          </p>
        )}
      </section>
    </div>
  );
}

function CardEditor({
  task,
  onClose,
  act,
}: {
  task: Task;
  onClose: () => void;
  act: (a: Action) => Promise<boolean>;
}) {
  const [c, set] = useState(task.card),
    [editVersion] = useState(task.version),
    [steps, ss] = useState(c.steps.join("\n")),
    [criteria, sc] = useState(c.criteria.join("\n")),
    [checks, setChecks] = useState(
      () =>
        new Map(
          c.criteria.flatMap((item, i) => {
            const check = c.acceptance?.[i];
            return check ? [[item, check] as const] : [];
          }),
        ),
    );
  const lines = (v: string) =>
    v
      .split("\n")
      .map((x) => x.trim())
      .filter(Boolean);
  return (
    <Modal title="编辑需求卡" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (
            await act({
              kind: "edit",
              version: editVersion,
              card: {
                ...c,
                steps: lines(steps),
                criteria: lines(criteria),
                acceptance: lines(criteria).map((item) => {
                  const check = checks.get(item);
                  if (check && (check.type === "auto" || check.steps.trim()))
                    return check;
                  return {
                    type: "manual",
                    steps: [c.verification, "逐项核对预期：" + item]
                      .filter(Boolean)
                      .join("\n"),
                  };
                }),
              },
            })
          )
            onClose();
        }}
      >
        {(["scope", "exclusions"] as const).map((k, i) => (
          <label key={k}>
            {["需求范围", "排除项"][i]}
            <textarea
              required
              value={c[k]}
              onChange={(e) => set({ ...c, [k]: e.target.value })}
            />
          </label>
        ))}
        <label>
          任务拆分（每行一项）
          <textarea value={steps} onChange={(e) => ss(e.target.value)} />
        </label>
        {!demoMode && (
          <details className="specFold">
            <summary>逐项设置检查</summary>
            {lines(criteria).map((item, i) => {
              const check = checks.get(item);
              const value =
                check?.type === "auto" ? check.command : (check?.steps ?? "");
              const update = (next: Acceptance) =>
                setChecks((prev) => new Map(prev).set(item, next));
              return (
                <label key={item + i}>
                  {item}
                  <select
                    value={check?.type ?? "manual"}
                    aria-label={"验收方式 " + (i + 1)}
                    onChange={(e) =>
                      update(
                        e.target.value === "auto"
                          ? { type: "auto", command: "" }
                          : { type: "manual", steps: "" },
                      )
                    }
                  >
                    <option value="manual">人工复核</option>
                    <option value="auto">自动命令</option>
                  </select>
                  <textarea
                    required={check?.type === "auto"}
                    value={value}
                    placeholder={
                      check?.type === "auto"
                        ? "例如 node --test"
                        : "操作步骤和预期现象"
                    }
                    onChange={(e) =>
                      update(
                        check?.type === "auto"
                          ? { type: "auto", command: e.target.value }
                          : { type: "manual", steps: e.target.value },
                      )
                    }
                  />
                </label>
              );
            })}
            <label className="inline">
              <input
                type="checkbox"
                checked={!!c.setup}
                onChange={(e) =>
                  set({
                    ...c,
                    setup: e.target.checked
                      ? "npm ci --ignore-scripts"
                      : undefined,
                  })
                }
              />
              验收前运行 npm ci --ignore-scripts
            </label>
          </details>
        )}
        <label>
          验收标准（每行一项）
          <textarea value={criteria} onChange={(e) => sc(e.target.value)} />
        </label>
        <label>
          检查方式
          <textarea
            value={c.verification ?? ""}
            onChange={(e) => set({ ...c, verification: e.target.value })}
          />
        </label>
        <button
          className="primary"
          disabled={
            !lines(steps).length || !lines(criteria).length || !c.scope.trim()
          }
        >
          保存需求卡
        </button>
      </form>
    </Modal>
  );
}
function App() {
  const [tasks, sTasks] = useState<Task[]>([]),
    [workspace, setWorkspace] = useState(savedWorkspace),
    [id, sId] = useState(location.hash.slice(1)),
    [tab, sTab] = useState(0),
    [view, sView] = useState<"desk" | "history">("desk"),
    [modal, sModal] = useState(""),
    [confirmVersion, setConfirmVersion] = useState(0),
    [open, sOpen] = useState(false),
    [busy, sBusy] = useState(false),
    [err, sErr] = useState(""),
    [fail, sFail] = useState(false),
    [query, sQuery] = useState(""),
    [ready, setReady] = useState(false);
  const [recentRepos, setRecentRepos] = useState(() =>
    recentRepositories([
      ...savedRecentRepositories(),
      ...(workspace ? [workspace] : []),
    ]),
  );
  const [openingRepo, setOpeningRepo] = useState("");
  const repoOpenAttempt = useRef(0);
  const [draftReplies, setDraftReplies] = useState<Record<string, string>>({});
  const lock = useRef(false);
  const follow = useRef(true);
  function up(t: Task) {
    sTasks((ts) =>
      ts.some((x) => x.id === t.id)
        ? ts.map((x) => (x.id === t.id && t.updated >= x.updated ? t : x))
        : [t, ...ts],
    );
  }
  useEffect(() => {
    let alive = true;
    api
      .list()
      .then((ts) => {
        if (!alive) return;
        sTasks((current) => {
          const merged = new Map(ts.map((task) => [task.id, task]));
          for (const task of current) {
            if ((merged.get(task.id)?.updated ?? 0) < task.updated)
              merged.set(task.id, task);
          }
          return [...merged.values()].sort((a, b) => b.updated - a.updated);
        });
        const initial =
          ts.find((x) => x.id === location.hash.slice(1)) || ts[0];
        if (initial) sTab(stageOf(initial));
        setReady(true);
      })
      .catch((e) => {
        sErr(e.message);
        setReady(true);
      });
    const off = api.subscribe(up, sErr);
    return () => {
      alive = false;
      off();
    };
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(recentReposKey, JSON.stringify(recentRepos));
    } catch {
      // The recent list remains available for this session.
    }
  }, [recentRepos]);
  const t =
    tasks.find((x) => x.id === id) ?? (workspace ? undefined : tasks[0]);
  const repo = t?.repo ?? workspace;
  const repoChoices = recentRepositories([
    ...recentRepos,
    ...tasks.map((task) => task.repo),
  ]);
  function stopOpeningRepo() {
    repoOpenAttempt.current++;
    setOpeningRepo("");
  }
  function enter(repo: Repo) {
    stopOpeningRepo();
    setWorkspace(repo);
    setRecentRepos((recent) => recentRepositories([repo, ...recent]));
    try {
      localStorage.setItem(workspaceKey, JSON.stringify(repo));
    } catch {
      // The current view remains available without persistence.
    }
    sId("");
    history.replaceState(null, "", location.pathname + location.search);
    sView("desk");
    sOpen(false);
    sModal("");
    sErr("");
  }
  async function openWorkspace(repo: RecentRepo) {
    const attempt = ++repoOpenAttempt.current;
    setOpeningRepo(repo.path);
    sOpen(false);
    sErr("");
    try {
      const inspected = await api.inspect(repo.path);
      if (attempt === repoOpenAttempt.current) enter(inspected);
    } catch (error) {
      if (attempt === repoOpenAttempt.current) {
        setOpeningRepo("");
        const message = error instanceof Error ? error.message : String(error);
        sErr("无法打开 " + repo.name + "。" + message);
      }
    }
  }
  function openDialog(name: "new" | "open-repo" | "workspace-task") {
    stopOpeningRepo();
    sOpen(false);
    sModal(name);
  }
  function select(x: Task) {
    stopOpeningRepo();
    setRecentRepos((recent) => recentRepositories([x.repo, ...recent]));
    sId(x.id);
    history.replaceState(null, "", "#" + x.id);
    sView("desk");
    follow.current = true;
    sTab(stageOf(x));
    sOpen(false);
    sModal("");
    sErr("");
  }
  async function act(a: Action) {
    if (!t || lock.current) return false;
    lock.current = true;
    sBusy(true);
    sErr("");
    try {
      const u = await api.act(t.id, a);
      up(u);
      if (a.kind === "confirm" || a.kind === "retry" || a.kind === "repair") {
        follow.current = true;
        sTab(stageOf(u));
      }
      return true;
    } catch (e) {
      sErr(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      lock.current = false;
      sBusy(false);
    }
  }
  const stage = t ? stageOf(t) : 0;
  useEffect(() => {
    if (follow.current) sTab(stage);
  }, [stage, t?.id]);
  function nav(v: "desk" | "history") {
    stopOpeningRepo();
    sView(v);
    sOpen(false);
  }
  return (
    <div className="shell">
      <a className="skip" href="#main">
        跳至任务内容
      </a>
      {open && (
        <button
          className="scrim"
          onClick={() => sOpen(false)}
          aria-label="收起导航"
        />
      )}
      <aside className={open ? "show" : ""}>
        <div className="brand">
          <span>
            <Layers3 size={26} />
          </span>
          <div>
            <strong>交付台</strong>
          </div>
        </div>
        <button className="primary newTask" onClick={() => openDialog("new")}>
          <Plus size={17} />
          新建任务
        </button>
        {repo && (
          <section className="workspace">
            <div className="workspaceLabel">
              <FolderGit2 size={15} />
              当前工作空间
            </div>
            <strong title={repo.path}>{repo.name}</strong>
            <span title={repo.branch}>
              <GitBranch size={13} />
              {repo.branch}
            </span>
          </section>
        )}
        <div className="navgroup">
          {repo && (
            <button
              className={"nav " + (view === "desk" && !t ? "active" : "")}
              onClick={() => enter(repo)}
            >
              <FolderGit2 />
              仓库工作区
            </button>
          )}
          <button
            className={
              "nav " + (view === "desk" && (t || !workspace) ? "active" : "")
            }
            onClick={() => nav("desk")}
          >
            <LayoutDashboard />
            任务工作台
          </button>
          <button
            className={"nav " + (view === "history" ? "active" : "")}
            onClick={() => nav("history")}
          >
            <History />
            任务记录
          </button>
        </div>
        <div className="recent">
          {repoChoices.length > 0 && (
            <div className="sideLabel">最近打开的仓库</div>
          )}
          {repoChoices.map((item) => {
            const active = view === "desk" && !t && workspace?.path === item.path;
            const opening = openingRepo === item.path;
            return (
              <button
                key={item.path}
                className={"recentItem recentRepo " + (active ? "current" : "")}
                title={item.path}
                aria-label={"打开 " + item.name + "，" + item.path}
                aria-current={active ? "page" : undefined}
                disabled={opening}
                onClick={() => void openWorkspace(item)}
              >
                {opening ? (
                  <LoaderCircle size={15} className="spin" />
                ) : (
                  <FolderGit2 size={15} />
                )}
                <span>
                  {item.name}
                  <small>{item.path}</small>
                </span>
              </button>
            );
          })}
          <button
            className="recentItem recentRepo"
            onClick={() => openDialog("open-repo")}
          >
            <Plus size={15} />
            打开仓库
          </button>
        </div>
        <div className="recent">
          <div className="sideLabel">最近任务</div>
          {tasks.slice(0, 6).map((x) => (
            <button
              className={
                "recentItem " +
                (view === "desk" && x.id === t?.id ? "current" : "")
              }
              title={x.title + " · " + names[x.status]}
              aria-label={x.title + "，" + names[x.status]}
              onClick={() => select(x)}
              key={x.id}
            >
              <i className={x.status} />
              <span>{x.title}</span>
            </button>
          ))}
        </div>
      </aside>
      <div className="mainwrap">
        <header className="top">
          <button
            className="icon menu"
            aria-expanded={open}
            aria-label="打开导航"
            onClick={() => sOpen(true)}
          >
            <PanelLeft />
          </button>
          <LayoutDashboard size={16} aria-hidden="true" />
          <span>工作空间</span>
          <ChevronRight size={14} aria-hidden="true" />
          <strong>
            {view === "history"
              ? "任务记录"
              : !t && workspace
                ? "仓库工作区"
                : "任务工作台"}
          </strong>
          <button className="mode" onClick={() => sModal("info")}>
            <i />
            {demoMode ? "演示环境" : "服务环境"}
          </button>
        </header>
        <main id="main">
          {view === "history" && <h1 className="pageTitle">任务记录</h1>}
          {openingRepo && (
            <p className="activity" role="status">正在读取仓库信息…</p>
          )}
          {err && (
            <div className="error" role="alert">
              <AlertCircle size={16} />
              {err}
              <button aria-label="关闭提示" onClick={() => sErr("")}>
                <X size={14} />
              </button>
            </div>
          )}
          {view === "history" ? (
            <section className="panel">
              <header>
                <Search size={18} />
                <input
                  aria-label="搜索任务"
                  placeholder="搜索需求、仓库或任务编号"
                  value={query}
                  onChange={(e) => sQuery(e.target.value)}
                />
              </header>
              {tasks
                .filter((x) =>
                  (x.title + x.id + x.repo.name)
                    .toLowerCase()
                    .includes(query.toLowerCase()),
                )
                .map((x) => (
                  <TaskRow key={x.id} task={x} select={select} />
                ))}
              {!tasks.some((x) =>
                (x.title + x.id + x.repo.name)
                  .toLowerCase()
                  .includes(query.toLowerCase()),
              ) && <p className="content">没有匹配的任务。</p>}
            </section>
          ) : t ? (
            <div className="desk" key={t.id}>
              <header className="taskHeading">
                <Badge status={t.status} />
                <div className="headingRow">
                  <h1>{t.title}</h1>
                  <time
                    className="updated"
                    dateTime={new Date(t.updated).toISOString()}
                  >
                    更新于 {timeOf(t.updated)}
                  </time>
                </div>
                <div className="repoMeta">
                  <span title={t.repo.path}>
                    <FolderGit2 />
                    {t.repo.name}
                  </span>
                  <span>
                    <GitBranch />
                    {t.repo.branch}
                  </span>
                  <span title={t.repo.base}>
                    <GitCommitHorizontal />
                    {t.repo.base.slice(0, 7)}
                  </span>
                </div>
              </header>
              <nav className="workflow" aria-label="任务工作流">
                {stages.map(({ label }, i) => {
                  const {
                    tone,
                    description,
                    mark: Mark,
                  } = stepAppearance(i, stage, t.status);
                  return (
                    <button
                      key={label}
                      aria-label={label}
                      aria-description={description}
                      aria-pressed={tab === i}
                      aria-current={stage === i ? "step" : undefined}
                      title={label + " · " + description}
                      className={tone}
                      onClick={() => {
                        follow.current = false;
                        sTab(i);
                      }}
                    >
                      <span className="stepMark" aria-hidden="true">
                        <Mark size={14} strokeWidth={2.5} />
                      </span>
                      <span>{label}</span>
                      {i < stages.length - 1 && (
                        <ChevronRight
                          className="connector"
                          size={12}
                          aria-hidden="true"
                        />
                      )}
                    </button>
                  );
                })}
              </nav>
              <div
                key={tab}
                className={"stageBody " + (tab === 0 ? "clarify" : "")}
              >
                {tab === 0 ? (
                  <>
                    <AgentChat
                      t={t}
                      act={act}
                      busy={busy || !!t.clarifying}
                      msg={draftReplies[t.id] ?? ""}
                      set={(text) =>
                        setDraftReplies((prev) => ({ ...prev, [t.id]: text }))
                      }
                    />
                    <Spec
                      t={t}
                      edit={() => sModal("edit")}
                      confirm={() => {
                        sFail(false);
                        setConfirmVersion(t.version);
                        sModal("confirm");
                      }}
                      cancel={() => {
                        void act({ kind: "cancel" });
                      }}
                      busy={busy}
                    />
                  </>
                ) : tab === 1 ? (
                  <Plan t={t} act={act} busy={busy} />
                ) : tab === 2 ? (
                  <Run t={t} act={act} busy={busy} />
                ) : tab === 3 ? (
                  <Checks t={t} act={act} busy={busy} openRepair={() => {
                    sErr("");
                    sModal("repair");
                  }} />
                ) : (
                  <Review t={t} />
                )}
              </div>
            </div>
          ) : workspace ? (
            <Workspace
              repo={workspace}
              tasks={tasks.filter((task) => task.repo.path === workspace.path)}
              select={select}
              create={() => openDialog("workspace-task")}
              ready={ready}
            />
          ) : (
            <p className="activity" role="status">
              {!ready && <LoaderCircle size={16} className="spin" />}
              {ready ? "打开一个仓库以开始。" : "正在读取任务…"}
            </p>
          )}
        </main>
      </div>
      {(modal === "new" || modal === "open-repo" || modal === "workspace-task") && (
        <NewTask
          initialPath={modal === "open-repo" ? "" : repo?.path ?? ""}
          openOnly={modal === "open-repo"}
          workspaceRepo={modal === "workspace-task" ? workspace : undefined}
          onClose={() => sModal("")}
          onOpen={enter}
          onNew={(x) => {
            up(x);
            select(x);
          }}
        />
      )}
      {modal === "edit" && t && (
        <CardEditor task={t} onClose={() => sModal("")} act={act} />
      )}
      {modal === "repair" && t && (
        <RepairDialog
          task={t}
          act={act}
          busy={busy}
          error={err}
          onClose={() => sModal("")}
          onReturn={() => {
            follow.current = false;
            sTab(3);
            sModal("");
          }}
        />
      )}
      {modal === "info" && (
        <Modal title="运行环境" onClose={() => sModal("")}>
          <p>
            {demoMode
              ? "当前使用浏览器模拟执行器。任务保存在此浏览器中，文件差异、提交号和检查输出均为示例。"
              : "任务、仓库信息和执行事件来自已配置的后端。"}
          </p>
        </Modal>
      )}
      {modal === "confirm" && t && (
        <Modal title="确认执行范围" onClose={() => sModal("")}>
          <p>
            {t.title} · v{confirmVersion}
          </p>
          <div className="confirmRows">
            <p>
              <FolderGit2 />
              {t.repo.path}
            </p>
            <p>
              <GitBranch />
              {t.repo.branch} @ {t.repo.base.slice(0, 7)}
            </p>
            <p>
              <ShieldCheck />
              使用已提交的基线，在独立任务工作树内修改文件
            </p>
            <p>
              <Box />
              {t.model}
            </p>
          </div>
          {!demoMode && (
            <p className="muted">
              模型将读取所列仓库的相关已提交源码。自动命令将在任务工作树中运行。
              {t.card.setup && " 依赖准备 · " + t.card.setup}
            </p>
          )}
          {t.card.acceptance?.some((check) => check.type === "auto") && (
            <ul>
              {t.card.acceptance.flatMap((check, i) =>
                check.type === "auto"
                  ? [
                      <li key={i}>
                        AC-{String(i + 1).padStart(2, "0")} ·{" "}
                        <code>{check.command}</code>
                      </li>,
                    ]
                  : [],
              )}
            </ul>
          )}
          {demoMode && (
            <>
              <p className="muted">本次将模拟执行，各项结果仅用于预览。</p>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={fail}
                  onChange={(e) => sFail(e.target.checked)}
                />
                模拟验收失败
              </label>
            </>
          )}
          {err && <p role="alert">{err}</p>}
          <button
            className="primary"
            disabled={
              busy ||
              t.clarifying ||
              !t.readyToConfirm ||
              t.version !== confirmVersion
            }
            onClick={async () => {
              if (
                await act({
                  kind: "confirm",
                  version: confirmVersion,
                  ...(demoMode ? { simulateFailure: fail } : {}),
                })
              )
                sModal("");
            }}
          >
            开始执行
            <ArrowRight size={16} />
          </button>
        </Modal>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
