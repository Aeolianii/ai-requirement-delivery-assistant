import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import type { Task } from "../src/contracts.ts";
import { Problem } from "./schema.ts";

export type StoredTask = Task & {
  internal: { attempt: number; implemented: boolean };
};

export function view(task: StoredTask): Task {
  const { internal, ...publicTask } = task;
  return { ...publicTask, retryMode: internal.implemented ? "verify" : "execute" };
}

export class Store {
  private readonly lease: DatabaseSync;
  private readonly db: DatabaseSync;
  private readonly listeners = new Set<(task: Task) => void>();

  constructor(data: string) {
    this.lease = new DatabaseSync(join(data, "service-lock.sqlite"));
    try {
      // The OS releases the SQLite lock if this server is killed.
      this.lease.exec("BEGIN EXCLUSIVE");
    } catch (err) {
      this.lease.close();
      if (err instanceof Error && /locked/i.test(err.message))
        throw new Error("已有交付台服务正在使用此数据目录。");
      throw err;
    }
    try {
      this.db = new DatabaseSync(join(data, "tasks.sqlite"));
      this.db.exec(`
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS tasks (
          id TEXT PRIMARY KEY, updated INTEGER NOT NULL, state TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS versions (
          task_id TEXT NOT NULL, version INTEGER NOT NULL, base TEXT NOT NULL,
          card TEXT NOT NULL, model TEXT NOT NULL, approved_at INTEGER,
          PRIMARY KEY (task_id, version)
        ) STRICT;
      `);
    } catch (err) {
      this.lease.close();
      throw err;
    }
  }

  list() {
    const rows = this.db
      .prepare("SELECT state FROM tasks ORDER BY updated DESC, id")
      .all();
    return rows.map(({ state }) => JSON.parse(String(state)) as StoredTask);
  }

  task(id: string) {
    const row = this.db.prepare("SELECT state FROM tasks WHERE id = ?").get(id);
    if (!row) throw new Problem(404, "任务不存在。");
    return JSON.parse(String(row.state)) as StoredTask;
  }

  save(task: StoredTask) {
    task.updated = Math.max(Date.now(), task.updated + 1);
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `
        INSERT INTO tasks (id, updated, state) VALUES (?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET updated=excluded.updated, state=excluded.state
      `,
        )
        .run(task.id, task.updated, JSON.stringify(task));
      this.db
        .prepare(
          `
        INSERT INTO versions (task_id, version, base, card, model, approved_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (task_id, version) DO UPDATE SET approved_at=COALESCE(versions.approved_at, excluded.approved_at)
      `,
        )
        .run(
          task.id,
          task.version,
          task.repo.base,
          JSON.stringify(task.card),
          task.model,
          task.approval?.version === task.version ? task.approval.at : null,
        );
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    for (const listener of this.listeners) listener(view(task));
    return view(task);
  }

  subscribe(listener: (task: Task) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  close() {
    this.db.close();
    this.lease.close();
  }
}
