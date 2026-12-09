import Fastify from "fastify";
import { mkdir, readFile, readdir, realpath } from "node:fs/promises";
import { extname, join } from "node:path";
import type { Task } from "../src/contracts.ts";
import { Agent, type AgentConfig } from "./agent.ts";
import { Git } from "./git.ts";
import {
  parse,
  actionSchema,
  createSchema,
  inspectSchema,
  Problem,
} from "./schema.ts";
import { Store, view } from "./store.ts";
import { Tasks } from "./tasks.ts";

type Options = {
  data: string;
  agent: AgentConfig;
  checkTimeout: number;
  origins?: string[];
  web?: string;
};

export async function createApp(options: Options) {
  await mkdir(options.data, { recursive: true });
  const data = await realpath(options.data);
  const git = new Git(data);
  const agent = new Agent(options.agent, git);
  const store = new Store(data);
  const tasks = new Tasks(store, git, agent, options.checkTimeout);
  const app = Fastify({ bodyLimit: 128 * 1024 });
  const streams = new Set<() => void>();
  const origins = new Set(options.origins ?? []);
  try {
    await tasks.recover();
    app.addHook("onRequest", (req, reply, done) => {
      if (!/^(127\.0\.0\.1|localhost)(?::\d+)?$/i.test(req.headers.host ?? ""))
        return reply.code(403).send({ message: "服务仅接受本机访问。" });
      const origin = req.headers.origin;
      const localOrigin = "http://" + req.headers.host;
      if (origin && origin !== localOrigin && !origins.has(origin))
        return reply
          .code(403)
          .send({ message: "此页面来源未获准访问本地 API。" });
      if (origin)
        reply
          .header("Access-Control-Allow-Origin", origin)
          .header("Vary", "Origin");
      reply.header("X-Content-Type-Options", "nosniff");
      done();
    });
    app.options("/api/*", (_req, reply) =>
      reply
        .header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        .header("Access-Control-Allow-Headers", "Content-Type")
        .code(204)
        .send(),
    );
    app.setErrorHandler((err, _request, reply) => {
      if (err instanceof Problem)
        return reply
          .code(err.statusCode)
          .send({ message: agent.clean(err.message) });
      const code = (err as { statusCode?: number }).statusCode;
      if (code && code < 500)
        return reply
          .code(code)
          .send({ message: "请求格式无效或超过容量限制。" });
      console.error(
        agent.clean(err instanceof Error ? err.message : String(err)),
      );
      return reply
        .code(500)
        .send({ message: "本地服务操作失败，请查看服务终端后重试。" });
    });
    app.setNotFoundHandler((_req, reply) =>
      reply.code(404).send({ message: "此页面或接口不存在。" }),
    );
    app.get("/api/tasks", () => store.list().map(view));
    app.post("/api/repos/inspect", (req) =>
      git.inspect(parse(inspectSchema, req.body).path),
    );
    app.post("/api/tasks", async (req, reply) => {
      const { repo, title } = parse(createSchema, req.body);
      reply.code(201);
      return tasks.create(repo, title);
    });
    app.post<{ Params: { id: string } }>("/api/tasks/:id/actions", (req) =>
      tasks.act(req.params.id, parse(actionSchema, req.body)),
    );
    app.get("/api/events", (req, reply) => {
      reply.hijack();
      const response = reply.raw;
      response.writeHead(200, {
        ...(req.headers.origin
          ? {
              "Access-Control-Allow-Origin": req.headers.origin,
              Vary: "Origin",
            }
          : {}),
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      response.flushHeaders();
      function send(task: Task) {
        if (response.destroyed || response.writableEnded) return;
        if (response.writableLength > 8_000_000) return close();
        response.write("data: " + JSON.stringify(task) + "\n\n");
      }
      const unsub = store.subscribe(send);
      const timer = setInterval(() => {
        if (!response.destroyed && !response.writableEnded)
          response.write(": heartbeat\n\n");
      }, 15_000);
      const close = () => {
        clearInterval(timer);
        unsub();
        streams.delete(close);
        if (!response.writableEnded) response.end();
      };
      streams.add(close);
      response.once("close", close);
      response.once("error", close);
      response.write("retry: 1000\n\n");
      store.list().map(view).forEach(send);
    });
    if (options.web) {
      const web = options.web;
      const index = await readFile(join(web, "index.html")).catch(
        () => undefined,
      );
      if (index) {
        const dir = join(web, "assets");
        const assets = new Set(await readdir(dir).catch(() => []));
        const mime: Record<string, string> = {
          ".js": "text/javascript",
          ".css": "text/css",
        };
        app.get("/", (_req, reply) =>
          reply.type("text/html; charset=utf-8").send(index),
        );
        app.get<{ Params: { file: string } }>(
          "/assets/:file",
          async (req, reply) => {
            const file = req.params.file;
            if (!assets.has(file)) return reply.callNotFound();
            return reply
              .type(mime[extname(file)] ?? "application/octet-stream")
              .header("Cache-Control", "public, max-age=31536000, immutable")
              .send(await readFile(join(dir, file)));
          },
        );
      } else {
        app.get("/", (_req, reply) =>
          reply
            .code(503)
            .send({ message: "请先运行 npm run build 生成前端。" }),
        );
      }
    }
    app.addHook("preClose", async () => {
      for (const close of streams) close();
    });
    app.addHook("onClose", async () => {
      await tasks.close();
      store.close();
    });
    return app;
  } catch (err) {
    store.close();
    throw err;
  }
}
