import { spawn } from "node:child_process";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { Problem } from "./schema.ts";

export const windows = process.platform === "win32";
const allowedEnv = new Set([
  "PATH",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USERPROFILE",
  "HOME",
  "LOCALAPPDATA",
  "APPDATA",
  "LANG",
  "LC_ALL",
  "NPM_CONFIG_CACHE",
]);
export const commandEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    allowedEnv.has(key.toUpperCase()),
  ),
);

export function redact(value: string, key = "") {
  return (key ? value.replaceAll(key, "[已脱敏]") : value)
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\bBearer\s+[\w.+/=-]+/gi, "Bearer [已脱敏]")
    .replace(
      /\b(sk-[\w-]{12,}|gh[pousr]_[\w]{12,}|github_pat_[\w]{12,}|AKIA[A-Z0-9]{16})\b/g,
      "[已脱敏]",
    )
    .replace(
      /((?:api[_-]?key|access[_-]?token|password|secret|_authToken)["']?\s*[:=]\s*["']?)[^"\s',;]+/gi,
      "$1[已脱敏]",
    );
}

type Result = {
  code: number | null;
  output: string;
  outputTail: string;
  error: string;
  ms: number;
  stopped?: "timeout" | "cancelled";
  overflow: boolean;
};
type Options = {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeout?: number | null;
  onStdout?: (text: string) => void;
  limit?: number;
};

export function run(
  file: string,
  args: string[],
  options: Options,
): Promise<Result> {
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const limit = options.limit ?? 128 * 1024;
    let stopped: Result["stopped"];
    let killDone: Promise<void> | undefined;
    let overflow = false;
    let output = "",
      outputTail = "",
      error = "";
    const outDecoder = new StringDecoder("utf8"),
      errDecoder = new StringDecoder("utf8");
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: options.env ?? commandEnv,
      windowsHide: true,
      detached: !windows,
      stdio: ["ignore", "pipe", "pipe"],
    });
    function terminate(reason: Result["stopped"]) {
      if (stopped) return;
      stopped = reason;
      const pid = child.pid;
      if (!pid) return;
      if (windows) {
        killDone = new Promise((done) => {
          const killer = spawn(
            join(
              process.env.SystemRoot ?? "C:/Windows",
              "System32",
              "taskkill.exe",
            ),
            ["/pid", String(pid), "/t", "/f"],
            { windowsHide: true, stdio: "ignore" },
          );
          killer.once("error", () => {
            child.kill();
            done();
          });
          killer.once("close", (code) => {
            if (code !== 0) child.kill();
            done();
          });
        });
      } else {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          child.kill();
        }
      }
    }
    const onAbort = () => terminate("cancelled");
    const timer =
      options.timeout === null
        ? undefined
        : setTimeout(() => terminate("timeout"), options.timeout ?? 30_000);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    function cleanup() {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
    }
    function capture(existing: string, piece: string) {
      if (existing.length + piece.length > limit) overflow = true;
      return existing + piece.slice(0, Math.max(0, limit - existing.length));
    }
    child.stdout.on("data", (chunk: Buffer) => {
      const piece = outDecoder.write(chunk);
      output = capture(output, piece);
      outputTail = (outputTail + piece).slice(-4096);
      options.onStdout?.(piece);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      error = capture(error, errDecoder.write(chunk));
    });
    child.once("error", (err) => {
      cleanup();
      reject(err);
    });
    child.once("close", async (code) => {
      cleanup();
      await killDone;
      const remaining = outDecoder.end();
      output = capture(output, remaining);
      error = capture(error, errDecoder.end());
      resolve({
        code,
        output,
        outputTail: (outputTail + remaining).slice(-4096),
        error,
        ms: Date.now() - started,
        stopped,
        overflow,
      });
    });
  });
}

export function hasEmptyTestRun(output: string) {
  return /^1\.\.0[ \t]*\r?\n# tests 0[ \t]*\r?$/m.test(output);
}

export function checkArgs(command: string) {
  const args = command.trim().split(/ +/);
  if (
    args[0] === "node" &&
    args[1] === "--test" &&
    args
      .slice(2)
      .every(
        (file) =>
          /^(?:\.\/)?[a-zA-Z0-9_][\w./-]*\.(?:[cm]?js|[cm]?ts)$/.test(file) &&
          !file.split("/").includes(".."),
      )
  )
    return { kind: "node" as const, args: args.slice(1) };
  if (args.length === 2 && command.trim() === "npm test")
    return {
      kind: "npm" as const,
      script: "test",
      args: ["--ignore-scripts", "test"],
    };
  if (
    args.length === 3 &&
    args[0] === "npm" &&
    args[1] === "run" &&
    /^[\w][\w:-]*$/.test(args[2])
  )
    return {
      kind: "npm" as const,
      script: args[2],
      args: ["--ignore-scripts", "run", args[2]],
    };
  throw new Problem(
    422,
    "自动检查支持 node --test [测试文件]、npm test 或 npm run <脚本>。其他检查请填写人工步骤。",
  );
}

export function npmCommand(args: string[]): [string, string[]] {
  const cli = process.env.npm_execpath;
  if (cli && /[/\\]npm-cli\.js$/i.test(cli))
    return [process.execPath, [cli, ...args]];
  if (windows)
    return [
      process.execPath,
      [
        join(process.execPath, "..", "node_modules/npm/bin/npm-cli.js"),
        ...args,
      ],
    ];
  return ["npm", args];
}
