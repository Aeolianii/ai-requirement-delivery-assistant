import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const files = new Map([
  ["/", ["index.html", "text/html"]],
  ["/src/main.js", ["src/main.js", "text/javascript"]],
  ["/src/todos.js", ["src/todos.js", "text/javascript"]],
]);
createServer(async (req, res) => {
  const match = files.get(req.url?.split("?")[0]);
  if (!match) return res.writeHead(404).end();
  try {
    const body = await readFile(new URL(match[0], import.meta.url));
    res
      .writeHead(200, { "Content-Type": match[1] + "; charset=utf-8" })
      .end(body);
  } catch {
    res.writeHead(500).end();
  }
}).listen(4321, "127.0.0.1", () => console.log("http://127.0.0.1:4321"));
