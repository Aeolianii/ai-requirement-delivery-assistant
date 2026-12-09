import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import type { Repo, Task } from "../src/contracts.ts";
import { commandEnv, run, windows } from "./process.ts";
import { Problem } from "./schema.ts";

type GitOptions = {
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  limit?: number;
};
export type Change = { path: string; content: string | null };
type Entry = { path: string; type: string };

function samePath(a: string, b: string) {
  return windows
    ? resolve(a).toLowerCase() === resolve(b).toLowerCase()
    : resolve(a) === resolve(b);
}

function posixParts(path: string) {
  const parts = path.split("/");
  if (
    parts.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        /[\x00-\x1f<>:"\\|?*]|[ .]$/.test(part) ||
        /^(?:\.git(?:~\d+)?|\.env(?:\..*)?|\.npmrc|\.netrc|node_modules|\.ssh|\.aws|\.codex|\.gitmodules|\.gitattributes)(?:$)/i.test(
          part,
        ) ||
        /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part) ||
        /(?:\.(?:pem|key|pfx|p12|kdbx)$|^(?:credentials|secrets)(?:\.|$))/i.test(
          part,
        ),
    )
  )
    throw new Problem(422, "文件路径超出允许的源码范围。");
  return parts;
}

function sourcePath(path: string) {
  try {
    posixParts(path);
    return true;
  } catch {
    return false;
  }
}

export class Git {
  readonly data: string;
  constructor(data: string) {
    this.data = data;
  }
  canRead(path: string) {
    return sourcePath(path);
  }

  async call(cwd: string, args: string[], options: GitOptions = {}) {
    return run(
      "git",
      [
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=" + join(this.data, "disabled-hooks"),
        "-c",
        "core.quotePath=false",
        "-c",
        "core.symlinks=false",
        "-c",
        "commit.gpgSign=false",
        ...args,
      ],
      {
        cwd,
        signal: options.signal,
        timeout: 60_000,
        limit: options.limit ?? 2_000_000,
        env: {
          ...commandEnv,
          GIT_OPTIONAL_LOCKS: "0",
          GIT_TERMINAL_PROMPT: "0",
          GIT_LITERAL_PATHSPECS: "1",
          GIT_AUTHOR_NAME: "Delivery Desk",
          GIT_COMMITTER_NAME: "Delivery Desk",
          GIT_AUTHOR_EMAIL: "delivery@localhost",
          GIT_COMMITTER_EMAIL: "delivery@localhost",
          ...options.env,
        },
      },
    );
  }

  async get(cwd: string, args: string[], options?: GitOptions) {
    const result = await this.call(cwd, args, options);
    options?.signal?.throwIfAborted();
    if (result.code !== 0 || result.stopped || result.overflow)
      throw new Problem(
        422,
        "Git 操作失败（" +
          args[0] +
          "）。" +
          (result.overflow
            ? "输出超过本地任务的容量限制。"
            : result.error.trim().slice(0, 1500)),
      );
    return result.output;
  }

  async inspect(path: string): Promise<Repo> {
    if (!isAbsolute(path) || (windows && !/^[a-z]:[\\/]/i.test(path)))
      throw new Problem(400, "请输入本机 Git 仓库的绝对路径。");
    const cwd = await realpath(path).catch(() => "");
    if (!cwd || !(await lstat(cwd)).isDirectory())
      throw new Problem(404, "目录不存在或无法读取，请更换路径。");
    const root = await this.call(cwd, ["rev-parse", "--show-toplevel"]);
    if (root.code !== 0)
      throw new Problem(422, "该目录不在 Git 工作区内，请更换路径。");
    const repoPath = await realpath(root.output.trimEnd());
    const [head, branch, status] = await Promise.all([
      this.call(repoPath, ["rev-parse", "--verify", "HEAD^{commit}"]),
      this.get(repoPath, ["branch", "--show-current"]),
      this.get(repoPath, [
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=normal",
      ]),
    ]);
    if (head.code !== 0)
      throw new Problem(422, "该仓库还没有提交，请先提交基线。");
    return {
      path: repoPath,
      name: basename(repoPath),
      base: head.output.trim(),
      branch: branch.trim() || "游离 HEAD",
      dirty: !!status,
    };
  }

  async ensureWorktree(t: Task, signal: AbortSignal) {
    const rel = relative(t.repo.path, this.data);
    if (
      rel === "" ||
      (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep))
    )
      throw new Problem(
        422,
        "任务数据目录位于目标仓库内，请将 DELIVERY_DATA_DIR 配置到仓库之外。",
      );
    const workdir = this.workdir(t);
    const repo = await this.inspect(t.repo.path);
    if (!samePath(repo.path, t.repo.path))
      throw new Problem(409, "原仓库位置已变化。");
    await this.get(repo.path, ["cat-file", "-e", t.repo.base + "^{commit}"], {
      signal,
    });
    const existing = await lstat(workdir).catch(
      (err: NodeJS.ErrnoException) => {
        if (err.code !== "ENOENT") throw err;
        return undefined;
      },
    );
    if (!existing) {
      await mkdir(dirname(workdir), { recursive: true });
      await this.get(
        repo.path,
        ["worktree", "add", "-b", this.branch(t), workdir, t.repo.base],
        { signal },
      );
    }
    await this.verifyWorktree(t);
    return workdir;
  }

  workdir(t: Task) {
    return join(this.data, "worktrees", t.id);
  }
  branch(t: Task) {
    return "delivery/" + t.id;
  }

  async verifyWorktree(t: Task) {
    const cwd = this.workdir(t);
    if (!samePath(await realpath(cwd), cwd))
      throw new Problem(409, "任务工作树位置已变化。");
    const [top, branch, common, original] = await Promise.all([
      this.get(cwd, ["rev-parse", "--show-toplevel"]),
      this.get(cwd, ["branch", "--show-current"]),
      this.get(cwd, [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ]),
      this.get(t.repo.path, [
        "rev-parse",
        "--path-format=absolute",
        "--git-common-dir",
      ]),
    ]);
    if (
      !samePath(top.trimEnd(), cwd) ||
      branch.trim() !== this.branch(t) ||
      !samePath(common.trimEnd(), original.trimEnd())
    )
      throw new Problem(409, "任务工作树或分支已变化，请恢复任务分支后重试。");
    await this.get(cwd, ["merge-base", "--is-ancestor", t.repo.base, "HEAD"]);
  }

  async entries(
    cwd: string,
    tree: string,
    signal?: AbortSignal,
  ): Promise<Map<string, Entry>> {
    const content = await this.get(cwd, ["ls-tree", "-rz", tree], {
      signal,
      limit: 8_000_000,
    });
    const entries = new Map<string, Entry>();
    for (const line of content.split("\0")) {
      if (!line) continue;
      const tab = line.indexOf("\t");
      const path = line.slice(tab + 1);
      entries.set(path, { path, type: line.slice(0, 6) });
    }
    return entries;
  }

  async readSource(
    cwd: string,
    tree: string,
    entry: Entry,
    signal?: AbortSignal,
  ) {
    if (!sourcePath(entry.path) || !/^100(?:644|755)$/.test(entry.type))
      return undefined;
    const result = await this.call(cwd, ["show", tree + ":" + entry.path], {
      signal,
      limit: 24_000,
    });
    signal?.throwIfAborted();
    if (
      result.code === 0 &&
      !result.overflow &&
      !/[\0\uFFFD]/.test(result.output)
    )
      return result.output;
  }

  async apply(t: Task, changes: Change[], signal: AbortSignal) {
    await this.verifyWorktree(t);
    const cwd = this.workdir(t);
    const entries = await this.entries(cwd, "HEAD", signal);
    const paths = new Set<string>();
    for (const change of changes) {
      const parts = posixParts(change.path);
      const key = parts.join("/").toLowerCase();
      if (paths.has(key))
        throw new Problem(422, "执行器重复修改了同一个文件。");
      paths.add(key);
    }
    // Validate the whole batch before the first write.
    const targets = await Promise.all(
      changes.map(async (change) => {
        const parts = posixParts(change.path);
        const tracked = entries.get(change.path);
        if (tracked && !/^100(?:644|755)$/.test(tracked.type))
          throw new Problem(422, "无法修改 Git 链接或子模块：" + change.path);
        if (!tracked) {
          const ignored = await this.call(
            cwd,
            ["check-ignore", "--", change.path],
            {
              signal,
              env: { GIT_LITERAL_PATHSPECS: "0" },
            },
          );
          signal.throwIfAborted();
          if (ignored.code === 0)
            throw new Problem(422, "无法写入 Git 忽略的文件：" + change.path);
          if (ignored.code !== 1)
            throw new Problem(
              422,
              "无法确认文件是否被 Git 忽略：" + change.path,
            );
        }
        const target = await this.safeTarget(cwd, parts);
        if (change.content === null && !target.stat)
          throw new Problem(422, "要删除的文件不存在：" + change.path);
        return { change, parts };
      }),
    );
    for (const { change, parts } of targets) {
      signal.throwIfAborted();
      const target = await this.safeTarget(cwd, parts, true);
      signal.throwIfAborted();
      if (change.content === null) await rm(target.path);
      else {
        const temp = join(
          dirname(target.path),
          ".delivery-edit-" + randomUUID(),
        );
        try {
          await writeFile(temp, change.content, {
            flag: "wx",
            mode: target.stat ? target.stat.mode & 0o777 : 0o644,
          });
          await rename(temp, target.path);
        } finally {
          await rm(temp, { force: true });
        }
      }
    }
  }

  async safeTarget(root: string, parts: string[], create = false) {
    let path = root;
    for (const [index, part] of parts.entries()) {
      path = join(path, part);
      const last = index === parts.length - 1;
      const stat = await lstat(path).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== "ENOENT") throw err;
        return undefined;
      });
      if (
        stat &&
        (stat.isSymbolicLink() ||
          !samePath(await realpath(path), path) ||
          (last ? !stat.isFile() : !stat.isDirectory()))
      )
        throw new Problem(
          422,
          "不能通过链接、目录或特殊文件写入：" + parts.join("/"),
        );
      if (last) return { path, stat };
      if (!stat && create) await mkdir(path);
    }
    throw new Problem(422, "缺少文件名。");
  }

  async snapshot(t: Task, signal?: AbortSignal) {
    await this.verifyWorktree(t);
    const cwd = this.workdir(t);
    const index = join(this.data, "index-" + randomUUID());
    const options = { env: { GIT_INDEX_FILE: index }, signal };
    try {
      await this.get(cwd, ["read-tree", "HEAD"], options);
      await this.get(cwd, ["add", "-A", "--", "."], options);
      return (await this.get(cwd, ["write-tree"], options)).trim();
    } finally {
      await rm(index, { force: true });
      await rm(index + ".lock", { force: true });
    }
  }

  async commit(t: Task, tree: string, signal: AbortSignal) {
    const cwd = this.workdir(t);
    const head = (
      await this.get(cwd, ["rev-parse", "HEAD"], { signal })
    ).trim();
    if (
      tree ===
      (await this.get(cwd, ["rev-parse", head + "^{tree}"], { signal })).trim()
    )
      return head;
    const commit = (
      await this.get(
        cwd,
        [
          "commit-tree",
          tree,
          "-p",
          head,
          "-m",
          "feat: implement delivery task " + t.id,
        ],
        { signal },
      )
    ).trim();
    await this.get(
      cwd,
      ["update-ref", "refs/heads/" + this.branch(t), commit, head],
      { signal },
    );
    await this.get(cwd, ["read-tree", commit], { signal });
    return commit;
  }

  async diffs(t: Task, tree: string, signal?: AbortSignal) {
    const cwd = this.workdir(t);
    const args = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames"];
    const names = (
      await this.get(cwd, [...args, "--name-only", "-z", t.repo.base, tree], {
        signal,
      })
    )
      .split("\0")
      .filter(Boolean);
    const files: Task["files"] = [];
    let remaining = 2_000_000;
    for (const path of names) {
      const limit = Math.max(0, Math.min(256_000, remaining));
      const result =
        limit &&
        (await this.call(
          cwd,
          [...args, "--no-color", t.repo.base, tree, "--", path],
          { signal, limit },
        ));
      signal?.throwIfAborted();
      if (result && result.code !== 0)
        throw new Problem(422, "无法读取文件差异：" + path);
      const diff = result ? result.output : "";
      remaining -= diff.length;
      files.push({
        path,
        diff:
          diff +
          (!result || result.overflow
            ? "\n[差异过大，请在本地 Git 中查看完整差异]"
            : ""),
      });
    }
    return files;
  }
}
