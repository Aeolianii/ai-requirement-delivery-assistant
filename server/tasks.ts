import { randomUUID } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import type {
  Action,
  Card,
  ClarificationQuestion,
  Evidence,
  Repo,
  Status,
  Task,
} from "../src/contracts.ts";
import { Agent, type RepairRequest } from "./agent.ts";
import { Git, type Change } from "./git.ts";
import { Previews } from "./preview.ts";
import {
  checkArgs,
  commandEnv,
  hasEmptyTestRun,
  npmCommand,
  run,
  windows,
} from "./process.ts";
import { criteriaFor, Problem } from "./schema.ts";
import { Store, type StoredTask, view } from "./store.ts";

type Job = { controller: AbortController; done: Promise<void> };
const stoppedStatuses: Status[] = ["failed", "cancelled", "interrupted"];
const number = (index: number) => "AC-" + String(index + 1).padStart(2, "0");
const quote = (text: string) =>
  windows
    ? "'" + text.replaceAll("'", "''") + "'"
    : "'" + text.replaceAll("'", "'\\''") + "'";

export class Tasks {
  private readonly drafts = new Map<string, Job>();
  private readonly taskLocks = new Set<string>();
  private readonly previews = new Previews();
  private job?: Job & { task: StoredTask };
  private closing = false;
  private readonly store: Store;
  private readonly git: Git;
  private readonly agent: Agent;
  private readonly checkTimeout: number;

  constructor(store: Store, git: Git, agent: Agent, checkTimeout: number) {
    this.store = store;
    this.git = git;
    this.agent = agent;
    this.checkTimeout = checkTimeout;
  }

  async recover() {
    for (const t of this.store.list()) {
      if (t.status === "running") {
        await this.capture(t);
        t.status = "interrupted";
        if (t.repair?.state === "running")
          t.repair = { ...t.repair, state: "failed", message: "服务重启，修复中断。" };
        this.record(
          t,
          "已中断",
          "服务重新启动，已保留执行记录。请核对工作树后重新执行。",
        );
        this.store.save(t);
      } else if (t.clarifying) {
        t.clarifying = false;
        this.record(t, "需求澄清", "上次模型请求已中断，可以重新发送说明。");
        this.store.save(t);
      }
      if (t.status === "draft" && t.model !== this.agent.label)
        this.modelChange(t);
      if (t.preview?.url || (!t.preview && t.commit)) {
        const guide = await this.previewGuide(t);
        if (guide || t.preview) {
          t.preview = guide;
          this.store.save(t);
        }
      }
      this.recoverCheckResults(t);
    }
  }

  private modelChange(t: StoredTask) {
    t.change = {
      reason: "模型服务已变更，请核对新的执行器后确认。",
      previous: t.card,
    };
    t.model = this.agent.label;
    if (t.approval?.version === t.version) t.readyToConfirm = true;
    t.status = "draft";
    t.version++;
    t.checks = [];
    t.internal.implemented = false;
    return this.store.save(t);
  }

  async create(input: Pick<Repo, "path" | "base">, title: string) {
    const repo = await this.git.inspect(input.path);
    if (repo.base !== input.base)
      throw new Problem(
        409,
        "仓库基准已有变化，请重新查看仓库信息后创建任务。",
      );
    const at = Date.now();
    const t: StoredTask = {
      id: "TK-" + randomUUID(),
      title,
      repo,
      status: "draft",
      version: 1,
      updated: at,
      card: {
        scope: title,
        exclusions: "仅处理用户确认的行为。",
        steps: ["实现并验证约定行为"],
        criteria: ["补充具体操作和预期结果。"],
      },
      messages: [{ role: "user", text: title, at }],
      logs: [],
      files: [],
      checks: [],
      checkHistory: [],
      workdir: "",
      commit: "",
      reproduce: "",
      model: this.agent.label,
      internal: { attempt: 0, implemented: false },
    };
    if (this.agent.configured) return this.beginDraft(t);
    this.reply(
      t,
      "模型尚未配置。配置后端的 DELIVERY_MODEL_KEY 后，可以继续需求澄清。",
    );
    return this.store.save(t);
  }

  async act(id: string, action: Action) {
    if (this.closing) throw new Problem(503, "服务正在关闭，请稍后重试。");
    const t = this.store.task(id);
    if (this.taskLocks.has(id))
      throw new Problem(409, "正在处理人工复核或预览，请稍后重试。");
    switch (action.kind) {
      case "message":
        this.requireDraft(t);
        this.agent.requireConfigured();
        t.messages.push({ role: "user", text: action.text, at: Date.now() });
        return this.beginDraft(t);
      case "edit":
        this.requireDraft(t);
        if (action.version !== undefined && action.version !== t.version)
          throw new Problem(409, "需求卡已更新，请打开最新版本再编辑。");
        this.validateCard(action.card);
        t.card = action.card;
        if (t.version === 1) t.readyToConfirm = true;
        t.version++;
        this.record(
          t,
          "需求澄清",
          "已保存用户编辑的需求卡 v" + t.version + "。",
        );
        return this.store.save(t);
      case "confirm":
        if (action.version !== t.version)
          throw new Problem(409, "需求版本已更新，请确认最新版本。");
        if (t.status !== "draft" && t.approval?.version === t.version)
          return view(t);
        this.requireDraft(t);
        this.available();
        this.agent.requireConfigured();
        if (!t.readyToConfirm)
          throw new Problem(
            409,
            "需求澄清尚未完成，请补充说明并核对更新后的需求卡。",
          );
        this.validateCard(t.card);
        t.approval = { version: t.version, base: t.repo.base, at: Date.now() };
        return this.start(t);
      case "retry":
        if (!stoppedStatuses.includes(t.status))
          throw new Problem(409, "当前任务无法重试。");
        this.available();
        if (!t.approval || t.approval.version !== t.version)
          throw new Problem(409, "重试前请确认最新需求版本。");
        if (t.model !== this.agent.label) return this.modelChange(t);
        if (!t.internal.implemented) this.agent.requireConfigured();
        return this.start(t);
      case "repair": {
        const failures = t.checks.filter(
          (e) => e.status === "fail" && e.commit === t.commit,
        );
        if (t.status !== "failed" || t.commit !== action.commit || !failures.length)
          throw new Problem(409, "当前交付版本没有可修复的验收失败项。");
        this.available();
        if (t.approval?.version !== t.version || t.model !== this.agent.label)
          throw new Problem(409, "请先确认最新的需求版本和执行器。");
        this.agent.requireConfigured();
        return this.start(t, {
          text: action.text,
          failures: failures.map((e) => {
            const criterion =
              number(e.criterion) + " · " + t.card.criteria[e.criterion];
            if (e.type === "manual")
              return {
                type: "manual",
                criterion,
                steps: e.command,
                observation: e.output,
              };
            return {
              type: "auto",
              criterion,
              command: e.command,
              exitCode: e.code,
              reason: e.reason,
              output:
                e.output.length > 4000
                  ? e.output.slice(0, 2000) + "\n[日志中段省略]\n" + e.output.slice(-2000)
                  : e.output,
            };
          }),
        });
      }
      case "cancel":
        if (t.status === "cancelled") return view(t);
        if (t.status === "draft" && t.change && t.approval) {
          t.status = "cancelled";
          this.drafts.get(t.id)?.controller.abort();
          t.clarifying = false;
          this.record(t, "已取消", "已取消范围变更，保留当前差异和历史记录。");
          return this.store.save(t);
        }
        if (t.status !== "running" || this.job?.task.id !== t.id)
          throw new Problem(409, "当前没有可取消的执行。");
        if (this.job.controller.signal.aborted) return view(t);
        this.job.controller.abort();
        this.record(
          this.job.task,
          "正在取消",
          "已请求停止当前操作，正在保留工作树与日志。",
        );
        return this.store.save(this.job.task);
      case "manual":
      case "start-preview":
      case "stop-preview":
        this.taskLocks.add(id);
        try {
          switch (action.kind) {
            case "manual":
              return await this.manual(t, action);
            case "start-preview":
              return await this.startPreview(t, action.commit);
            case "stop-preview":
              await this.previews.stop(id);
              return view(this.store.task(id));
          }
        } finally {
          this.taskLocks.delete(id);
        }
    }
  }

  private available() {
    if (this.job) throw new Problem(409, "请先完成或取消正在执行的任务。");
  }

  private requireDraft(t: Task) {
    if (t.status !== "draft")
      throw new Problem(409, "仅可编辑或确认待确认的需求。");
    if (t.clarifying) throw new Problem(409, "正在等待澄清结果，请稍后再试。");
  }

  private record(t: Task, stage: string, text: string, step?: number) {
    t.logs.push({ stage, text: this.agent.clean(text), at: Date.now(), step });
  }

  private reply(t: Task, text: string, questions?: ClarificationQuestion[]) {
    t.messages.push({
      role: "assistant",
      text: this.agent.clean(text),
      at: Date.now(),
      questions: questions?.map((question) => {
        const prompt = this.agent.clean(question.prompt);
        return question.type === "open"
          ? { type: "open", prompt, draft: this.agent.clean(question.draft) }
          : {
              type: question.type,
              prompt,
              options: question.options.map((option) => this.agent.clean(option)),
            };
      }),
    });
  }

  private message(err: unknown) {
    return this.agent.clean(err instanceof Error ? err.message : String(err));
  }

  private validateCard(card: Card) {
    for (const check of criteriaFor(card))
      if (check.type === "auto") checkArgs(check.command);
  }

  private beginDraft(t: StoredTask) {
    t.clarifying = true;
    t.readyToConfirm = false;
    this.record(t, "需求澄清", "正在读取基准提交并等待模型整理需求。");
    const result = this.store.save(t);
    const controller = new AbortController();
    const done = this.clarify(t.id, controller.signal).finally(() =>
      this.drafts.delete(t.id),
    );
    this.drafts.set(t.id, { controller, done });
    return result;
  }

  private async clarify(id: string, signal: AbortSignal) {
    const t = this.store.task(id);
    try {
      const response = await this.agent.clarify(t, signal, (details) => {
        signal.throwIfAborted();
        this.record(
          t,
          "需求澄清",
          "模型回复需修正格式，正在重试。" + details,
        );
        this.store.save(t);
      });
      signal.throwIfAborted();
      this.validateCard(response.card);
      t.card = response.card;
      t.readyToConfirm = response.readyToConfirm;
      t.version++;
      this.reply(t, response.message, response.questions);
      this.record(t, "需求澄清", "已保存需求卡 v" + t.version + "。");
    } catch (err) {
      if (signal.aborted && !this.closing) return;
      const message = signal.aborted
        ? "服务已停止，重启后可重新发送需求。"
        : this.message(err);
      this.reply(t, "本轮需求澄清未完成。 " + message);
      this.record(t, "需求澄清", message);
    }
    t.clarifying = false;
    this.store.save(t);
  }

  private start(t: StoredTask, repair?: RepairRequest) {
    const controller = new AbortController();
    t.internal.attempt++;
    t.started = Date.now();
    t.status = "running";
    if (t.preview) delete t.preview.url;
    if (repair) {
      t.repair = { state: "running", from: t.commit };
      this.record(t, "Agent 修复", "修复描述 · " + repair.text);
    } else {
      t.repair = undefined;
      t.checks = [];
      t.commit = "";
      t.reproduce = "";
    }
    this.record(
      t,
      "方案设计",
      "开始第 " +
        t.internal.attempt +
        " 次执行，使用需求卡 v" +
        t.version +
        "。",
    );
    const snapshot = this.store.save(t);
    const done = this.execute(t, controller.signal, repair).finally(() => {
      this.job = undefined;
    });
    this.job = { task: t, controller, done };
    return snapshot;
  }

  private async capture(t: StoredTask) {
    const cwd = this.git.workdir(t);
    if (!(await lstat(cwd).catch(() => undefined))?.isDirectory()) return;
    try {
      const tree = await this.git.snapshot(t);
      t.workdir = cwd;
      t.files = await this.diffs(t, tree);
      if (
        t.commit &&
        tree !==
          (await this.git.get(cwd, ["rev-parse", t.commit + "^{tree}"])).trim()
      ) {
        t.commit = "";
        t.reproduce = "";
        t.checks = [];
        t.preview = undefined;
      }
    } catch (err) {
      this.record(
        t,
        "交付审阅",
        "无法采集最新差异。已保留上次记录。 " + this.message(err),
      );
    }
  }

  private async diffs(t: Task, tree: string, signal?: AbortSignal) {
    return (await this.git.diffs(t, tree, signal)).map(({ path, diff }) => ({
      path,
      diff: this.agent.clean(diff),
    }));
  }

  private async execute(t: StoredTask, signal: AbortSignal, repair?: RepairRequest) {
    const log = (stage: string, text: string, step?: number) => {
      this.record(t, stage, text, step);
      this.store.save(t);
    };
    try {
      await this.previews.stop(t.id);
      signal.throwIfAborted();
      t.workdir = await this.git.ensureWorktree(t, signal);
      log("方案设计", "任务工作树已就绪：" + t.workdir);
      let tree = await this.git.snapshot(t, signal);
      let repairSummary: string | undefined;
      if (repair) {
        const reviewedTree = await this.deliveryTree(t, signal);
        await this.assertUnchanged(t, reviewedTree, signal);
        log("Agent 修复", "正在读取交付版本和验收失败记录。");
        const result = await this.agent.repair(t, reviewedTree, repair, signal);
        signal.throwIfAborted();
        if (!result.changes.length)
          throw new Problem(422, "未生成修复改动。" + result.summary);
        await this.assertUnchanged(t, reviewedTree, signal);
        await this.applyChanges(t, result.changes, signal);
        tree = await this.git.snapshot(t, signal);
        if (tree === reviewedTree)
          throw new Problem(422, "Agent 的修复没有产生代码差异。");
        repairSummary = this.agent.clean(result.summary);
        log("Agent 修复", repairSummary);
      } else if (!t.internal.implemented) {
        log("等待模型", "正在读取源码并生成实现方案。");
        const plan = await this.agent.plan(t, tree, signal);
        signal.throwIfAborted();
        if (plan.kind === "rescope") return this.rescope(t, plan);
        log("实现方案", plan.summary);
        for (const [index, step] of t.card.steps.entries()) {
          signal.throwIfAborted();
          log("等待模型", "正在准备修改：" + step, index);
          const result = await this.agent.implement(
            t,
            tree,
            plan.summary,
            index,
            signal,
          );
          signal.throwIfAborted();
          if (result.kind === "rescope") return this.rescope(t, result);
          if (result.changes.length) {
            log("修改文件", step, index);
            await this.applyChanges(t, result.changes, signal);
          }
          tree = await this.git.snapshot(t, signal);
          t.files = await this.diffs(t, tree, signal);
          log("代码实现", result.summary, index);
        }
        t.internal.implemented = true;
      } else {
        log("方案设计", "使用当前任务工作树重新运行验收。");
      }
      t.files = await this.diffs(t, tree, signal);
      t.commit = await this.git.commit(t, tree, signal);
      t.checks = [];
      t.reproduce = this.reproduction(t);
      t.preview = await this.previewGuide(t, signal);
      log("自动验收", "已保存待检提交 " + t.commit + "。");
      if (t.card.setup) {
        log("运行检查", t.card.setup);
        const [file, args] = npmCommand([
          "ci",
          "--ignore-scripts",
          "--no-audit",
          "--no-fund",
        ]);
        const options = this.commandOptions(t, signal);
        const setup = await run(file, args, options);
        const output = this.agent.clean(setup.output + "\n" + setup.error);
        log(
          "自动验收",
          `依赖准备 · ${setup.ms} ms · exit ${setup.code ?? "—"}\n${output}`,
        );
        signal.throwIfAborted();
        if (setup.code !== 0 || setup.stopped)
          throw new Problem(
            422,
            setup.stopped
              ? "依赖准备超时。请检查网络后重试。"
              : "依赖准备失败。请查看日志并修复后重试。",
          );
        await this.assertUnchanged(t, tree, signal);
      }
      for (const [criterion, check] of criteriaFor(t.card).entries()) {
        signal.throwIfAborted();
        if (check.type === "manual") {
          t.checks.push({
            criterion,
            type: "manual",
            status: "pending",
            command: check.steps,
            output: "",
            cwd: t.workdir,
            code: null,
            ms: null,
            commit: t.commit,
          });
          this.store.save(t);
          continue;
        }
        log("运行检查", number(criterion) + " · " + check.command);
        const e = await this.check(t, criterion, check.command, signal);
        try {
          if (!signal.aborted) await this.assertUnchanged(t, tree, signal);
        } catch (err) {
          e.status = "fail";
          e.reason = "changed";
          e.output += "\n" + this.message(err);
          this.evidence(t, e);
          throw err;
        }
        this.evidence(t, e);
        signal.throwIfAborted();
      }
      await this.assertUnchanged(t, tree, signal);
      t.status = this.result(t);
      if (t.repair)
        t.repair = {
          ...t.repair,
          state: t.status === "failed" ? "failed" : "completed",
          message:
            t.status === "failed"
              ? "已生成修复提交，仍有自动检查失败。"
              : repairSummary,
        };
      log(
        "交付审阅",
        t.status === "passed"
          ? "所有约定验收项均有通过证据。"
          : t.status === "review"
            ? "自动检查完成，请按步骤登记人工验收。"
            : "存在失败的检查，修复后可重新验收。",
      );
    } catch (err) {
      await this.capture(t);
      t.status = signal.aborted
        ? this.closing
          ? "interrupted"
          : "cancelled"
        : "failed";
      if (t.repair)
        t.repair = {
          ...t.repair,
          state: "failed",
          message: signal.aborted ? "修复已中断。" : this.message(err),
        };
      log(
        signal.aborted ? (this.closing ? "已中断" : "已取消") : "执行失败",
        signal.aborted
          ? "已停止后续操作，保留已采集的差异和检查记录。"
          : this.message(err),
      );
    }
  }

  private async applyChanges(t: Task, changes: Change[], signal: AbortSignal) {
    if (changes.some(({ content }) => content && this.agent.containsKey(content)))
      throw new Problem(422, "执行器输出含有模型凭据，已停止本批文件写入。");
    await this.git.apply(t, changes, signal);
  }

  private rescope(t: StoredTask, response: { reason: string; card: Card }) {
    this.validateCard(response.card);
    t.change = { reason: this.agent.clean(response.reason), previous: t.card };
    t.card = response.card;
    t.readyToConfirm = true;
    t.version++;
    t.status = "draft";
    t.internal.implemented = false;
    t.checks = [];
    this.reply(
      t,
      "执行已暂停。 " +
        response.reason +
        " 请核对新版需求卡后确认，或取消并查看已有改动。",
    );
    this.record(t, "等待确认", response.reason);
    this.store.save(t);
  }

  private commandOptions(t: Task, signal: AbortSignal) {
    return {
      cwd: t.workdir,
      signal,
      timeout: this.checkTimeout,
      env: this.commandEnv(),
    };
  }

  private commandEnv() {
    return {
      ...commandEnv,
      CI: "1",
      NO_COLOR: "1",
      GIT_TERMINAL_PROMPT: "0",
      NPM_CONFIG_USERCONFIG: join(this.git.data, "npmrc"),
      NPM_CONFIG_GLOBALCONFIG: join(this.git.data, "npmrc-global"),
    };
  }

  private async check(
    t: Task,
    criterion: number,
    command: string,
    signal: AbortSignal,
  ): Promise<Evidence> {
    const parsed = checkArgs(command);
    const e: Evidence = {
      criterion,
      type: "auto",
      status: "fail",
      command,
      output: "",
      code: null,
      ms: null,
      cwd: t.workdir,
      at: Date.now(),
      commit: t.commit,
    };
    try {
      let file: string = process.execPath,
        args = parsed.args;
      if (parsed.kind === "npm") {
        const entry = (
          await this.git.entries(t.repo.path, t.repo.base, signal)
        ).get("package.json");
        const baseline =
          entry &&
          (await this.git.readSource(t.repo.path, t.repo.base, entry, signal));
        const current = await this.localManifest(t);
        const script =
          baseline && JSON.parse(baseline).scripts?.[parsed.script];
        if (typeof script !== "string" || !script) {
          e.reason = "dependency";
          e.output =
            "基准提交未定义此 npm 脚本。请使用已约定的测试入口或人工步骤。";
          return e;
        }
        if (script !== current.scripts?.[parsed.script]) {
          e.reason = "changed";
          e.output =
            "任务工作树修改了已批准 npm 脚本的内容，请恢复原脚本后重试。";
          return e;
        }
        [file, args] = npmCommand(parsed.args);
        e.command = "npm " + parsed.args.join(" ");
      } else {
        for (const name of parsed.args.slice(1)) {
          const path = name.replace(/^\.\//, "");
          if (!this.git.canRead(path))
            throw new Problem(422, "测试入口超出源码范围。");
          await this.git.safeTarget(t.workdir, path.split("/"));
        }
      }
      const result = await run(file, args, this.commandOptions(t, signal));
      e.code = result.code;
      e.ms = result.ms;
      e.output =
        this.agent.clean(
          [result.output, result.error].filter(Boolean).join("\n"),
        ) + (result.overflow ? "\n[输出已达到本地记录上限]" : "");
      if (result.stopped) e.reason = result.stopped;
      else if (result.code === 0) {
        if (hasEmptyTestRun(result.output) || hasEmptyTestRun(result.outputTail))
          e.reason = "no-tests";
        else e.status = "pass";
      } else if (result.code === null) e.reason = "process";
      else if (
        /MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|Cannot find (?:module|package)|not recognized as|command not found|Missing script|No test files found|Could not find/i.test(
          e.output,
        )
      )
        e.reason = "dependency";
      else if (
        /ERR_ASSERTION|assertion|\bfail(?:ed|ure)?\b|not ok/i.test(e.output)
      )
        e.reason = "assertion";
      else e.reason = "process";
    } catch (err) {
      e.reason = signal.aborted ? "cancelled" : "process";
      e.output = this.message(err);
    }
    return e;
  }

  private async localManifest(
    t: Task,
  ): Promise<{ scripts?: Record<string, string> }> {
    const path = join(t.workdir, "package.json");
    const stat = await lstat(path).catch(() => undefined);
    if (
      !stat?.isFile() ||
      stat.isSymbolicLink() ||
      windowsFold(await realpath(path)) !== windowsFold(path)
    )
      return {};
    return JSON.parse(await readFile(path, "utf8"));
  }

  private async previewGuide(t: Task, signal?: AbortSignal): Promise<Task["preview"]> {
    if (!t.commit || !t.workdir || !criteriaFor(t.card).some((c) => c.type === "manual"))
      return;
    const startScript = async (cwd: string, commit: string) => {
      const entry = (await this.git.entries(cwd, commit, signal)).get("package.json");
      const content = entry && (await this.git.readSource(cwd, commit, entry, signal));
      return content ? JSON.parse(content).scripts?.start : undefined;
    };
    try {
      const baseline = await startScript(t.repo.path, t.repo.base);
      if (
        typeof baseline !== "string" ||
        !baseline.trim() ||
        (await startScript(t.workdir, t.commit)) !== baseline
      )
        return;
      const port = String(t.card.preview?.port ?? 3000);
      const start = "npm --ignore-scripts start";
      const command = t.card.preview?.portEnv
        ? windows
          ? "$env:PORT = " + quote(port) + "\n" + start
          : "PORT=" + port + " " + start
        : start;
      return {
        commit: t.commit,
        commands: [
          (windows ? "Set-Location -LiteralPath " : "cd ") + quote(t.workdir),
          "# 确认当前提交为 " + t.commit,
          "git rev-parse HEAD",
          command,
        ].join("\n"),
      };
    } catch {
      signal?.throwIfAborted();
      return;
    }
  }

  private async startPreview(t: StoredTask, commit: string) {
    if (
      !["review", "failed", "passed"].includes(t.status) ||
      t.commit !== commit ||
      t.preview?.commit !== commit
    )
      throw new Problem(409, "当前交付版本没有可启动的预览。");
    const tree = await this.deliveryTree(t);
    await this.assertUnchanged(t, tree);
    if (t.preview.url && this.previews.has(t.id)) return view(t);
    const documentedPort = criteriaFor(t.card)
      .flatMap((check) =>
        check.type === "manual"
          ? [...check.steps.matchAll(/http:\/\/(?:127\.0\.0\.1|localhost):(\d+)\b/g)]
          : [],
      )
      .map((match) => Number(match[1]))
      .find((port) => port > 0 && port <= 65535);
    const url = await this.previews.start(
      t.id,
      t.workdir,
      this.commandEnv(),
      t.card.preview?.port ?? documentedPort,
      t.card.preview?.portEnv,
      () => this.previewEnded(t.id, commit),
    );
    try {
      await this.assertUnchanged(t, tree);
      if (!this.previews.has(t.id))
        throw new Problem(422, "预览进程已退出，请重新启动。");
    } catch (err) {
      await this.previews.stop(t.id);
      throw err;
    }
    t.preview.url = url;
    return this.store.save(t);
  }

  private previewEnded(id: string, commit: string) {
    if (this.closing) return;
    const task = this.store.task(id);
    if (task.preview?.commit === commit && task.preview.url) {
      delete task.preview.url;
      this.store.save(task);
    }
  }

  private async deliveryTree(t: Task, signal?: AbortSignal) {
    return (
      await this.git.get(t.workdir, ["rev-parse", t.commit + "^{tree}"], { signal })
    ).trim();
  }

  private async assertUnchanged(t: Task, tree: string, signal?: AbortSignal) {
    const head = (
      await this.git.get(t.workdir, ["rev-parse", "HEAD"], { signal })
    ).trim();
    if (head !== t.commit || (await this.git.snapshot(t, signal)) !== tree)
      throw new Problem(
        409,
        "待验收代码发生变化，本轮结果失效。请核对差异并重试。",
      );
  }

  private evidence(t: StoredTask, e: Evidence) {
    t.checks = [...t.checks.filter((x) => x.criterion !== e.criterion), e].sort(
      (a, b) => a.criterion - b.criterion,
    );
    (t.checkHistory ??= []).push({
      version: t.version,
      attempt: t.internal.attempt,
      evidence: e,
    });
    this.store.save(t);
  }

  private result(t: Task): Status {
    if (t.checks.some((e) => e.status === "fail")) return "failed";
    return t.checks.length === t.card.criteria.length &&
      t.checks.every((e) => e.status === "pass" && e.commit === t.commit)
      ? "passed"
      : "review";
  }

  private recoverCheckResults(t: StoredTask) {
    const hasInvalidPass = (e: Evidence) =>
      e.type === "auto" &&
      e.status === "pass" &&
      e.code === 0 &&
      hasEmptyTestRun(e.output);
    const invalid = t.checks.filter(hasInvalidPass);
    const invalidHistory = (t.checkHistory ?? [])
      .map((attempt) => attempt.evidence)
      .filter(hasInvalidPass);
    if (!invalid.length && !invalidHistory.length) return;
    for (const check of [...invalid, ...invalidHistory]) {
      check.status = "fail";
      check.reason = "no-tests";
    }
    if (invalid.length && (t.status === "passed" || t.status === "review"))
      t.status = "failed";
    this.record(
      t,
      "验收记录更正",
      invalid.length
        ? "发现零条测试的验收项，请补充测试后重新执行。"
        : "已更正历史记录中零条测试的验收结果。",
    );
    this.store.save(t);
  }

  private async manual(
    t: StoredTask,
    action: Extract<Action, { kind: "manual" }>,
  ) {
    if (!["review", "failed", "passed"].includes(t.status) || !t.commit)
      throw new Problem(409, "当前任务无法登记人工复核。");
    const check = t.checks.find(
      (e) => e.criterion === action.criterion && e.type === "manual",
    );
    if (!check || check.commit !== t.commit)
      throw new Problem(409, "此验收项没有待复核的交付版本。");
    try {
      await this.assertUnchanged(t, await this.deliveryTree(t));
    } catch (err) {
      await this.previews.stop(t.id);
      t.status = "failed";
      t.checks = [];
      t.commit = "";
      t.reproduce = "";
      t.preview = undefined;
      await this.capture(t);
      this.record(t, "验收失效", this.message(err));
      this.store.save(t);
      throw new Problem(409, "待验收代码已变化，请重新执行后再登记。");
    }
    const e: Evidence = {
      ...check,
      at: Date.now(),
      status: action.pass ? "pass" : "fail",
      output: this.agent.clean(action.note ?? ""),
    };
    this.record(
      t,
      "人工复核",
      number(action.criterion) + (action.pass ? " · 通过" : " · 失败"),
    );
    t.status = this.result({
      ...t,
      checks: t.checks.map((item) =>
        item.criterion === e.criterion ? e : item,
      ),
    });
    this.evidence(t, e);
    return view(t);
  }

  private reproduction(t: Task) {
    const dir = join(this.git.data, "review-" + t.id);
    const prefix = windows ? "Set-Location -LiteralPath " : "cd ";
    const comment = (s: string) =>
      s
        .replace(/\r\n/g, "\n")
        .split("\n")
        .map((line) => "# " + line)
        .join("\n");
    return [
      "git -C " +
        quote(t.repo.path) +
        " worktree add --detach " +
        quote(dir) +
        " " +
        t.commit,
      prefix + quote(dir),
      ...(t.card.setup ? [t.card.setup + " --no-audit --no-fund"] : []),
      ...criteriaFor(t.card).flatMap((check, i) => [
        comment(number(i) + " · " + t.card.criteria[i]),
        check.type === "manual"
          ? comment(check.steps)
          : check.command.startsWith("npm ")
            ? "npm " + checkArgs(check.command).args.join(" ")
            : check.command,
      ]),
    ].join("\n");
  }

  async close() {
    this.closing = true;
    const active = [...this.drafts.values(), ...(this.job ? [this.job] : [])];
    for (const work of active) work.controller.abort();
    await Promise.allSettled([this.previews.close(), ...active.map((work) => work.done)]);
  }
}

function windowsFold(path: string) {
  return windows ? path.toLowerCase() : path;
}
