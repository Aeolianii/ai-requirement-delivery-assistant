import type { Gateway, Task, Repo } from "./contracts";
import { demo } from "./demo";
const root =
  import.meta.env.MODE === "demo"
    ? ""
    : (import.meta.env.VITE_API_BASE as string | undefined)
        ?.trim()
        .replace(/\/$/, "") || "/api";
export const demoMode = !root;
async function http<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(
    root + path,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  if (!r.ok) {
    const info = await r.json().catch(() => ({}));
    throw Error(info.message || "接口请求失败（" + r.status + "）");
  }
  return r.json();
}
export const api: Gateway = root
  ? {
      list: () => http<Task[]>("/tasks"),
      inspect: (path) => http<Repo>("/repos/inspect", { path }),
      create: (repo, title) => http<Task>("/tasks", { repo, title }),
      act: (id, action) =>
        http<Task>("/tasks/" + encodeURIComponent(id) + "/actions", action),
      subscribe(update, error) {
        const stream = new EventSource(root + "/events");
        stream.onmessage = (e) => {
          try {
            update(JSON.parse(e.data));
          } catch {
            error("事件格式错误。");
          }
        };
        stream.onopen = () => error("");
        stream.onerror = () => error("事件连接中断，正在重新连接。");
        return () => stream.close();
      },
    }
  : demo;
