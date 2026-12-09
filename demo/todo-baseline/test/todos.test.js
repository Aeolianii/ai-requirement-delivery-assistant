import assert from "node:assert/strict";
import { test } from "node:test";
import { addTodo, startingTodos, toggleTodo } from "../src/todos.js";

test("切换完成状态并保留其他事项", () => {
  const next = toggleTodo(startingTodos, 2);
  assert.equal(next[1].done, true);
  assert.equal(startingTodos[1].done, false);
  assert.equal(next[0], startingTodos[0]);
});

test("新增事项初始为未完成", () => {
  assert.deepEqual(addTodo(startingTodos, "写报告").at(-1), {
    id: 4,
    title: "写报告",
    done: false,
  });
});
