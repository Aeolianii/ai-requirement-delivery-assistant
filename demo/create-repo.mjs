import { spawnSync } from "node:child_process";
import { access, cp, mkdir, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [input, scenario, ...extra] = process.argv.slice(2);
if (!input || (scenario && scenario !== "--failure") || extra.length)
  throw new Error("用法 npm run demo:repo -- D:/projects/delivery-todo-demo [--failure]");
const target = resolve(input);
const source = fileURLToPath(new URL("./todo-baseline", import.meta.url));
if (
  await access(target).then(
    () => true,
    () => false,
  )
)
  throw new Error("目标目录已存在，请选择一个新的演示目录。");
await mkdir(target, { recursive: true });
for (const file of await readdir(source)) {
  await cp(resolve(source, file), resolve(target, file), {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
}
if (scenario === "--failure") {
  const checks = fileURLToPath(new URL("./failure/checks", import.meta.url));
  await cp(checks, resolve(target, "checks"), { recursive: true });
}
function git(...args) {
  const result = spawnSync("git", args, {
    cwd: target,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.status !== 0) throw result.error ?? new Error("Git 初始化失败。");
}
git("-c", "init.templateDir=", "init", "-b", "main");
git("add", "--all");
git(
  "-c",
  "user.name=Delivery Demo",
  "-c",
  "user.email=demo@localhost",
  "-c",
  "commit.gpgSign=false",
  "-c",
  "core.hooksPath=" + resolve(target, ".git/disabled-hooks"),
  "commit",
  "-m",
  "feat: add todo demo baseline",
);
console.log(target);
