import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.ts";

const home = fileURLToPath(new URL("..", import.meta.url));
const env = process.env;
function int(name: string, fallback: number, max: number) {
  const value = Number(env[name] ?? fallback);
  if (!Number.isInteger(value) || value < 1 || value > max)
    throw new Error("无效配置：" + name);
  return value;
}

const port = int("DELIVERY_PORT", 8000, 65_535);
const app = await createApp({
  data: resolve(
    env.DELIVERY_DATA_DIR ?? resolve(dirname(resolve(home)), ".delivery-desk"),
  ),
  web: resolve(home, "dist"),
  agent: {
    endpoint: env.DELIVERY_MODEL_BASE_URL ?? "https://api.deepseek.com",
    model: env.DELIVERY_MODEL_NAME ?? "deepseek-flash",
    key: env.DELIVERY_MODEL_KEY ?? "",
    timeout: int("DELIVERY_MODEL_TIMEOUT_MS", 90_000, 600_000),
  },
  checkTimeout: int("DELIVERY_CHECK_TIMEOUT_MS", 120_000, 600_000),
  origins: (
    env.DELIVERY_WEB_ORIGINS ?? "http://127.0.0.1:5173,http://127.0.0.1:4173"
  )
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
});

try {
  console.log("交付台：" + (await app.listen({ host: "127.0.0.1", port })));
} catch (err) {
  await app.close();
  throw err;
}
for (const event of ["SIGINT", "SIGTERM"] as const)
  process.once(event, () => {
    void app.close().catch(console.error);
  });
