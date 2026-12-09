import { useState } from "react";
import {
  ChevronRight,
  Circle,
  CircleCheck,
  CircleX,
  ClipboardCheck,
  Code2,
  Copy,
  FileCode2,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  ListChecks,
  LoaderCircle,
  Pencil,
  Play,
  RotateCcw,
  Square,
  Terminal,
  Workflow,
} from "lucide-react";
import type { Action, Evidence, Task } from "./contracts";
import { timeOf } from "./AgentChat";

type Controls = {
  t: Task;
  act: (a: Action) => Promise<boolean>;
  busy: boolean;
};
export function stageOf(t: Task) {
  if (t.status === "draft") return 0;
  if (t.status === "passed") return 4;
  if (t.status === "review" && t.checks.some((e) => e.status === "pending"))
    return 3;
  if (t.status === "review") return 4;
  const logs = t.logs.filter((l) => !t.started || l.at >= t.started);
  if (
    (t.checks.length && t.repair?.state !== "running") ||
    logs.some((l) => /运行检查|自动验收/.test(l.stage))
  )
    return 3;
  if (t.repair?.state === "running") return 2;
  if (logs.some((l) => /修改文件|代码实现/.test(l.stage)) || t.files.length)
    return 2;
  return 1;
}
const ac = (n: number) => "AC-" + String(n + 1).padStart(2, "0");
function checkMethod(t: Task, i: number, evidence?: Evidence) {
  const check = t.card.acceptance?.[i];
  return {
    type: evidence?.type ?? check?.type ?? "manual",
    instructions:
      evidence?.command ||
      (check?.type === "auto" ? check.command : check?.steps) ||
      t.card.verification ||
      t.card.criteria[i],
  };
}

const reasons: Record<NonNullable<Evidence["reason"]>, string> = {
  assertion: "断言失败",
  dependency: "检查入口或依赖缺失",
  timeout: "检查超时",
  cancelled: "执行已取消",
  process: "进程异常",
  changed: "代码或命令已变化",
  "no-tests": "未运行任何测试，请补充测试后重跑",
};
function Result({ e }: { e?: Evidence }) {
  const state = e?.status;
  const I =
    state === "pass" ? CircleCheck : state === "fail" ? CircleX : Circle;
  return (
    <span className={"result " + (state || "idle")}>
      <I size={13} />
      {state === "pass"
        ? "通过"
        : state === "fail"
          ? "失败"
          : state === "pending"
            ? "待复核"
            : "未执行"}
    </span>
  );
}
export function Spec({
  t,
  edit,
  confirm,
  cancel,
  busy,
}: {
  t: Task;
  edit: () => void;
  confirm: () => void;
  cancel: () => void;
  busy: boolean;
}) {
  return (
    <section className="surface spec">
      <header className="paneTitle">
        <span className="paneIcon">
          <ClipboardCheck />
        </span>
        <h2>需求确认卡</h2>
        <code className="version">v{t.version}</code>
        {t.status === "draft" && (
          <button
            className="edit"
            onClick={edit}
            disabled={busy || t.clarifying}
            aria-label="编辑需求卡"
          >
            <Pencil size={14} />
            编辑
          </button>
        )}
      </header>
      <div className="specbody">
        {t.clarifying && (
          <p className="activity" role="status">
            正在读取仓库并等待模型回复。
          </p>
        )}
        {t.status === "draft" && !t.clarifying && !t.readyToConfirm && (
          <p className="activity" role="status">
            {t.version === 1
              ? "请补充需求，或编辑需求卡写明范围与验收标准。"
              : "请在对话中补充说明，等待需求卡更新后再确认。"}
          </p>
        )}
        {t.status === "draft" && t.change && (
          <details className="specFold">
            <summary>本次变更 · {t.change.reason}</summary>
            <p>原范围 · {t.change.previous.scope}</p>
            <p>原排除项 · {t.change.previous.exclusions}</p>
            <ol>
              {t.change.previous.steps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ol>
            <ol>
              {t.change.previous.criteria.map((criterion, i) => (
                <li key={i}>{criterion}</li>
              ))}
            </ol>
          </details>
        )}
        <h3>需求目标</h3>
        <p className="goal">{t.title}</p>
        <h3>需求范围</h3>
        <p>{t.card.scope}</p>
        <details className="specFold">
          <summary>
            <ChevronRight />
            不包含的内容
          </summary>
          <p>{t.card.exclusions}</p>
        </details>
        <details className="specFold">
          <summary>
            <ChevronRight />
            任务拆分 <code>{t.card.steps.length}</code>
          </summary>
          <ol>
            {t.card.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        </details>
        <div className="sectionName">
          <ListChecks size={15} />
          <h3>验收标准</h3>
        </div>
        <div className="criteria">
          {t.card.criteria.map((c, i) => {
            const e = t.checks.find((x) => x.criterion === i);
            return (
              <details key={i}>
                <summary>
                  <span className="criterionId">{ac(i)}</span>
                  <strong>{c}</strong>
                  <Result e={e} />
                  <ChevronRight size={13} />
                </summary>
                <p>验证方式 · {checkMethod(t, i, e).instructions}</p>
              </details>
            );
          })}
        </div>
      </div>
      {t.status === "draft" && (
        <div className="specfoot">
          {t.change && t.approval && (
            <button onClick={cancel} disabled={busy}>
              取消任务
            </button>
          )}
          <button
            className="primary"
            onClick={confirm}
            disabled={busy || t.clarifying || !t.readyToConfirm}
          >
            <Play size={15} />
            确认并执行
          </button>
        </div>
      )}
    </section>
  );
}
function RunAction({ t, act, busy }: Controls) {
  if (t.status === "running")
    return (
      <button disabled={busy} onClick={() => act({ kind: "cancel" })}>
        <Square size={14} />
        取消执行
      </button>
    );
  if (
    ["cancelled", "interrupted", "failed"].includes(t.status) &&
    (!t.approval || t.approval.version === t.version)
  )
    return (
      <button
        className="primary"
        disabled={busy}
        onClick={() => act({ kind: "retry" })}
      >
        <RotateCcw size={14} />
        {t.retryMode === "verify" ? "重新验收" : "重新执行"}
      </button>
    );
  return null;
}
export function Plan({ t, act, busy }: Controls) {
  const plan = t.logs.filter((l) => /设计|方案/.test(l.stage));
  return (
    <div className="stageGrid">
      <section className="surface">
        <header className="paneTitle">
          <Workflow />
          <h2>实现方案</h2>
          <RunAction {...{ t, act, busy }} />
        </header>
        <div className="readable">
          <h3>需求目标</h3>
          <p>{t.title}</p>
          <h3>任务拆分</h3>
          <ol className="planList">
            {t.card.steps.map((s, i) => (
              <li key={i}>
                <code>{String(i + 1).padStart(2, "0")}</code>
                {s}
              </li>
            ))}
          </ol>
          <h3>设计记录</h3>
          {plan.length ? (
            plan.map((l, i) => (
              <p key={i}>
                <time>{timeOf(l.at)}</time> {l.text}
              </p>
            ))
          ) : (
            <p className="muted">
              暂无设计记录。确认需求后可在此查看实现思路。
            </p>
          )}
        </div>
      </section>
      <section className="surface">
        <header className="paneTitle">
          <FolderGit2 />
          <h2>执行上下文</h2>
        </header>
        <dl className="context">
          {Object.entries({
            目标仓库: t.repo.path,
            基准提交: t.repo.base,
            任务工作树: t.workdir || "尚未创建",
            执行器: t.model,
          }).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
export function Run({ t, act, busy }: Controls) {
  return (
    <section className="surface">
      <header className="paneTitle">
        <Terminal />
        <h2>执行过程</h2>
        <RunAction {...{ t, act, busy }} />
      </header>
      <div className="readable">
        <div className="repoLine">
          <GitBranch size={15} />
          {t.workdir || "等待创建任务工作树"}
        </div>
        {t.logs.length ? (
          <ol className="timeline">
            {t.logs.map((l, i) => (
              <li key={i}>
                <time>{timeOf(l.at)}</time>
                <i />
                <div>
                  <strong>
                    {l.stage}
                    {l.step != null ? " · 子任务 " + (l.step + 1) : ""}
                  </strong>
                  <p>{l.text}</p>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <p className="empty">确认需求并开始执行后，此处按时间展示操作。</p>
        )}
        {t.status === "running" && (
          <p className="activity" role="status">
            <LoaderCircle size={16} className="spin" />
            等待下一条执行事件
          </p>
        )}
      </div>
    </section>
  );
}
function DeliveryPreview({ t, act, busy }: Controls) {
  const [starting, setStarting] = useState(false);
  const [copied, setCopied] = useState("");
  const preview = t.preview;
  if (!preview || preview.commit !== t.commit || t.status === "running") return null;
  return (
    <section className="deliveryPreview" aria-label="交付预览">
      <div className="previewActions">
        <strong>交付预览</strong>
        <code title={preview.commit}>{preview.commit.slice(0, 12)}</code>
        {preview.url ? (
          <>
            <a href={preview.url} target="_blank" rel="noreferrer">{preview.url}</a>
            <button disabled={busy} onClick={() => act({ kind: "stop-preview" })}>
              停止预览
            </button>
          </>
        ) : (
          <button
            disabled={busy || starting}
            onClick={async () => {
              setStarting(true);
              try {
                await act({ kind: "start-preview", commit: preview.commit });
              } finally {
                setStarting(false);
              }
            }}
          >
            {starting ? <LoaderCircle size={14} className="spin" /> : <Play size={14} />}
            {starting ? "正在启动…" : "启动交付预览"}
          </button>
        )}
      </div>
      <details>
        <summary>手动启动指引</summary>
        <pre className="terminal">{preview.commands}</pre>
        <button onClick={async () => {
          try {
            await navigator.clipboard.writeText(preview.commands);
            setCopied("已复制");
          } catch {
            setCopied("请选中命令复制");
          }
        }}>
          <Copy size={14} />
          {copied || "复制启动命令"}
        </button>
      </details>
    </section>
  );
}

export function Checks({ t, act, busy, openRepair }: Controls & { openRepair: () => void }) {
  const [notes, setNotes] = useState<Record<number, string>>({});
  const canRepair =
    t.status === "failed" &&
    !!t.commit &&
    t.checks.some((e) => e.status === "fail" && e.commit === t.commit);
  return (
    <section className="surface">
      <header className="paneTitle">
        <ListChecks />
        <h2>验收检查</h2>
        <small>
          {t.checks.filter((e) => e.status === "pass").length} /{" "}
          {t.card.criteria.length} 项通过
        </small>
        <div className="checkActions">
          <RunAction {...{ t, act, busy }} />
          {canRepair && (
            <button disabled={busy} onClick={openRepair}>
              让 Agent 修复
            </button>
          )}
        </div>
      </header>
      <DeliveryPreview key={t.commit} {...{ t, act, busy }} />
      <div className="checkList">
        {t.card.criteria.map((c, i) => {
          const e = t.checks.find((x) => x.criterion === i);
          const method = checkMethod(t, i, e);
          const history = t.checkHistory?.filter(
            (attempt) => attempt.evidence.criterion === i,
          );
          return (
            <details key={i} className={"checkRow " + (e?.status || "")}>
              <summary>
                <ChevronRight size={14} />
                <code>{ac(i)}</code>
                <strong>{c}</strong>
                <Result e={e} />
              </summary>
              <div className="checkBody">
                {method.type === "auto" && e ? (
                  <>
                    <div className="terminalTitle">
                      <Terminal size={14} />
                      {method.instructions}
                      <span>
                        {e.ms != null ? e.ms + " ms" : ""}{" "}
                        {e.code != null ? " · exit " + e.code : ""}
                      </span>
                    </div>
                    <pre className="terminal">{e.output}</pre>
                  </>
                ) : (
                  <div>
                    <strong>
                      {method.type === "manual" ? "人工复核步骤" : "自动检查命令"}
                    </strong>
                    <p className="checkInstructions">{method.instructions}</p>
                  </div>
                )}
                {e?.cwd && <p>工作目录 · {e.cwd}</p>}
                {e?.reason && <p>{reasons[e.reason]}</p>}
                {e?.type === "manual" && e.output && (
                  <p className="checkInstructions">已登记观察 · {e.output}</p>
                )}
                {e?.type === "manual" &&
                  ["review", "failed", "passed"].includes(t.status) && (
                    <div className="manual">
                      <label>
                        复核观察结果（选填）
                        <textarea
                          aria-describedby={"manual-help-" + i}
                          rows={2}
                          maxLength={2400}
                          value={notes[i] ?? ""}
                          onChange={(ev) =>
                            setNotes({ ...notes, [i]: ev.target.value })
                          }
                        />
                      </label>
                      <small id={"manual-help-" + i} className="muted">
                        可记录实际现象，供后续 Agent 优化参考。
                      </small>
                      <div className="manualActions">
                        {[true, false].map((pass) => (
                          <button
                            key={String(pass)}
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              act({
                                kind: "manual",
                                criterion: i,
                                pass,
                                note: notes[i]?.trim() || undefined,
                              })
                            }
                          >
                            {pass ? "登记通过" : "登记失败"}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                {!!history?.length && (
                  <details>
                    <summary>历史记录 · {history.length} 次</summary>
                    {history.map(({ version, attempt, evidence }, index) => (
                      <div key={index}>
                        <p>
                          需求 v{version} · 第 {attempt} 次执行 ·{" "}
                          {evidence.status === "pass"
                            ? "通过"
                            : evidence.reason
                              ? reasons[evidence.reason]
                              : "失败"}
                          {evidence.code != null && " · exit " + evidence.code}
                          {evidence.ms != null && " · " + evidence.ms + " ms"}
                        </p>
                        <p>{evidence.command}</p>
                        {evidence.cwd && <p>{evidence.cwd}</p>}
                        {evidence.commit && <p>{evidence.commit}</p>}
                        {evidence.output && (
                          <pre className="terminal">{evidence.output}</pre>
                        )}
                      </div>
                    ))}
                  </details>
                )}
              </div>
            </details>
          );
        })}
      </div>
    </section>
  );
}
export function Review({ t }: { t: Task }) {
  const [file, setFile] = useState(""),
    [copied, setCopied] = useState("");
  const f = t.files.find((f) => f.path === file) || t.files[0];
  const lines = (f?.diff || "").split("\n").map((text) => ({
    text,
    kind: text.startsWith("@@")
      ? "hunk"
      : text.startsWith("+") && !text.startsWith("+++ ")
        ? "add"
        : text.startsWith("-") && !text.startsWith("--- ")
          ? "del"
          : "",
  }));
  return (
    <div className="stageGrid reviewGrid">
      <section className="surface">
        <header className="paneTitle">
          <FileDiff />
          <h2>文件差异</h2>
          <small>{t.files.length} 个文件</small>
        </header>
        {f ? (
          <>
            <div className="fileTabs">
              {t.files.map((x) => (
                <button
                  key={x.path}
                  aria-pressed={x.path === f.path}
                  onClick={() => setFile(x.path)}
                >
                  <FileCode2 size={15} />
                  {x.path}
                </button>
              ))}
            </div>
            <div className="diffScroll">
              <div className="diffStats">
                <span>当前文件</span>
                <b>+{lines.filter((l) => l.kind === "add").length}</b>
                <em>−{lines.filter((l) => l.kind === "del").length}</em>
              </div>
              <pre className="diff">
                {lines.map((line, i) => (
                  <span className={line.kind} key={i}>
                    {line.text || " "}
                  </span>
                ))}
              </pre>
            </div>
          </>
        ) : (
          <div className="empty">
            <Code2 />
            当前没有可审阅的文件差异。
          </div>
        )}
      </section>
      <section className="surface">
        <header className="paneTitle">
          <GitCommitHorizontal />
          <h2>交付与复验</h2>
        </header>
        <dl className="context">
          <div>
            <dt>需求卡</dt>
            <dd>v{t.approval?.version ?? t.version}</dd>
          </div>
          <div>
            <dt>基准提交</dt>
            <dd>{t.repo.base}</dd>
          </div>
          <div>
            <dt>交付提交</dt>
            <dd>{t.commit || "尚未生成"}</dd>
          </div>
          {t.workdir && (
            <div>
              <dt>任务工作树</dt>
              <dd>{t.workdir}</dd>
            </div>
          )}
        </dl>
        {t.reproduce && (
          <div className="repro">
            <h3>独立复验</h3>
            <pre className="terminal">{t.reproduce}</pre>
            <button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(t.reproduce);
                  setCopied("已复制");
                } catch {
                  setCopied("请选中命令复制");
                }
              }}
            >
              <Copy size={14} />
              {copied || "复制复验命令"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
