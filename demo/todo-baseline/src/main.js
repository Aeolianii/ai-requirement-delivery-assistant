import { addTodo, startingTodos, toggleTodo } from "./todos.js";

let todos = startingTodos;
const list = document.querySelector("#todos");
const input = document.querySelector("#title");

function render() {
  list.replaceChildren(
    ...todos.map((todo) => {
      const item = document.createElement("li");
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = todo.done;
      checkbox.addEventListener("change", () => {
        todos = toggleTodo(todos, todo.id);
        render();
      });
      label.append(checkbox, todo.title);
      item.append(label);
      return item;
    }),
  );
}
document.querySelector("#new-todo").addEventListener("submit", (event) => {
  event.preventDefault();
  todos = addTodo(todos, input.value);
  input.value = "";
  render();
});
render();
