import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { npmCommand, run } from "./process.ts";
import { Problem } from "./schema.ts";

const host = "127.0.0.1";
const preload = fileURLToPath(new URL("./preview-listener.cjs", import.meta.url));

function availablePort(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", (err: NodeJS.ErrnoException) => {
      reject(
        err.code === "EADDRINUSE"
          ? new Problem(409, "端口 " + port + " 已被其他进程占用，请先关闭旧预览。")
          : err,
      );
    });
    server.listen(port, host, () => {
      const actual = server.address();
      server.close((err) => {
        if (err || !actual || typeof actual === "string")
          reject(err ?? new Error("无法分配本地预览端口。"));
        else resolve(actual.port);
      });
    });
  });
}

type Running = { controller: AbortController; done: Promise<void> };

export class Previews {
  private readonly active = new Map<string, Running>();
  private closed = false;

  has(id: string) {
    return this.active.has(id);
  }

  async start(
    id: string,
    cwd: string,
    env: NodeJS.ProcessEnv,
    port: number | undefined,
    portEnv: "PORT" | undefined,
    onExit: () => void,
  ) {
    // A fixed port belonging to another process must never be reported as ready.
    const expected = portEnv ? await availablePort(0) : port;
    if (!portEnv && port != null) await availablePort(port);
    if (this.closed) throw new Problem(503, "本地服务正在关闭。");
    const controller = new AbortController();
    const marker = "delivery-preview-" + randomUUID();
    const markerLine = new RegExp(marker + ":(\\d+)\\r?\\n");
    const [file, args] = npmCommand(["--ignore-scripts", "start"]);
    let buffer = "";
    let accept!: (url: string) => void;
    let reject!: (error: unknown) => void;
    const ready = new Promise<string>((resolve, fail) => {
      accept = resolve;
      reject = fail;
    });
    const timer = setTimeout(() => {
      reject(new Problem(504, "预览启动超时，请按启动指引检查依赖和项目端口。"));
    }, 15_000);
    const done = run(file, args, {
      cwd,
      env: {
        ...env,
        NODE_OPTIONS: "--require=" + JSON.stringify(preload),
        DELIVERY_PREVIEW_MARKER: marker,
        ...(portEnv ? { [portEnv]: String(expected) } : {}),
      },
      signal: controller.signal,
      timeout: null,
      onStdout: (chunk) => {
        buffer = (buffer + chunk).slice(-4096);
        const match = markerLine.exec(buffer);
        if (!match) return;
        const actual = Number(match[1]);
        if (expected != null && actual !== expected) return;
        accept("http://" + host + ":" + actual);
      },
    })
      .then((result) => {
        if (/EADDRINUSE|address already in use/i.test(result.error + result.output))
          reject(new Problem(409, "预览端口已被占用，请先关闭旧预览。"));
        else reject(new Problem(422, "预览进程已退出，请按启动指引检查项目。"));
      }, reject)
      .finally(() => {
        this.active.delete(id);
        onExit();
      });
    this.active.set(id, { controller, done });
    try {
      const url = await ready;
      const response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3000)]),
      });
      await response.body?.cancel();
      if (response.status >= 400)
        throw new Problem(422, "预览首页返回 HTTP " + response.status + "。");
      return url;
    } catch (err) {
      await this.stop(id);
      throw err instanceof Problem
        ? err
        : new Problem(422, "无法打开预览首页，请按启动指引检查项目。");
    } finally {
      clearTimeout(timer);
    }
  }

  async stop(id: string) {
    const current = this.active.get(id);
    current?.controller.abort();
    await current?.done;
  }

  async close() {
    this.closed = true;
    await Promise.all([...this.active.keys()].map((id) => this.stop(id)));
  }
}
