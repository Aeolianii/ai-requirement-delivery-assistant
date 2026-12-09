export type Status =
  | "draft"
  | "running"
  | "passed"
  | "failed"
  | "cancelled"
  | "review"
  | "interrupted";
export type Card = {
  scope: string;
  exclusions: string;
  verification?: string;
  steps: string[];
  criteria: string[];
  acceptance?: Acceptance[];
  setup?: string;
  preview?: { port?: number; portEnv?: "PORT" };
};
export type Acceptance =
  { type: "auto"; command: string } | { type: "manual"; steps: string };
export type ClarificationQuestion =
  | { type: "single" | "multiple"; prompt: string; options: string[] }
  | { type: "open"; prompt: string; draft: string };
export type Message = {
  role: "user" | "assistant";
  text: string;
  at: number;
  questions?: ClarificationQuestion[];
};
export type Log = { at: number; stage: string; text: string; step?: number };
export type Repo = {
  path: string;
  name: string;
  branch: string;
  base: string;
  dirty: boolean;
};
export type Evidence = {
  criterion: number;
  type: "auto" | "manual";
  status: "pass" | "fail" | "pending";
  command: string;
  output: string;
  code: number | null;
  ms: number | null;
  cwd?: string;
  at?: number;
  reason?:
    | "assertion"
    | "dependency"
    | "timeout"
    | "cancelled"
    | "process"
    | "changed"
    | "no-tests";
  commit?: string;
};
export type CheckAttempt = {
  version: number;
  attempt: number;
  evidence: Evidence;
};
export type Task = {
  id: string;
  title: string;
  repo: Repo;
  status: Status;
  version: number;
  updated: number;
  card: Card;
  messages: Message[];
  logs: Log[];
  checks: Evidence[];
  files: { path: string; diff: string }[];
  workdir: string;
  commit: string;
  reproduce: string;
  model: string;
  approval?: { version: number; base: string; at: number };
  change?: { reason: string; previous: Card };
  checkHistory?: CheckAttempt[];
  clarifying?: boolean;
  readyToConfirm?: boolean;
  started?: number;
  simulatedFailure?: boolean;
  retryMode?: "verify" | "execute";
  preview?: { commit: string; commands: string; url?: string };
  repair?: {
    state: "running" | "completed" | "failed";
    from: string;
    message?: string;
  };
};
export type Action =
  | { kind: "message"; text: string }
  | { kind: "edit"; card: Card; version?: number }
  | { kind: "confirm"; version: number; simulateFailure?: boolean }
  | { kind: "cancel" }
  | { kind: "retry" }
  | { kind: "repair"; commit: string; text: string }
  | { kind: "start-preview"; commit: string }
  | { kind: "stop-preview" }
  | { kind: "manual"; criterion: number; pass: boolean; note?: string };
export interface Gateway {
  list(): Promise<Task[]>;
  inspect(path: string): Promise<Repo>;
  create(repo: Repo, title: string): Promise<Task>;
  act(id: string, action: Action): Promise<Task>;
  subscribe(
    update: (task: Task) => void,
    error: (message: string) => void,
  ): () => void;
}
