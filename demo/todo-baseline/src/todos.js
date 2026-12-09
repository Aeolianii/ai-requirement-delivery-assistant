export const startingTodos = [
  { id: 1, title: "整理待办", done: true },
  { id: 2, title: "复习验收标准", done: false },
  { id: 3, title: "准备演示素材", done: false },
];

export function toggleTodo(todos, id) {
  return todos.map((todo) =>
    todo.id === id ? { ...todo, done: !todo.done } : todo,
  );
}

export function addTodo(todos, title) {
  const id = Math.max(0, ...todos.map((todo) => todo.id)) + 1;
  return [...todos, { id, title, done: false }];
}
