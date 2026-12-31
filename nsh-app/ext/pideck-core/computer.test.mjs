import test from "node:test";
import assert from "node:assert/strict";
import computer from "./computer.mjs";

function toolsFor(platform) {
  const hooks = {}, tools = new Map();
  computer({
    on: (event, handler) => { hooks[event] = handler; },
    getAllTools: () => [],
    registerTool: tool => tools.set(tool.name, tool),
  });
  const original = Object.getOwnPropertyDescriptor(process, "platform");
  try {
    Object.defineProperty(process, "platform", { value: platform });
    hooks.session_start();
  } finally {
    Object.defineProperty(process, "platform", original);
  }
  return tools;
}

test("Linux exposes only AT-SPI operations and requires replacement", () => {
  const tools = toolsFor("linux");
  assert.deepEqual([...tools.keys()], ["cua_status", "cua_apps", "cua_tree", "cua_press", "cua_type"]);
  for (const { parameters } of tools.values()) {
    assert.equal(parameters.additionalProperties, false);
    assert.ok(!("mayDisturb" in parameters.properties));
    assert.ok(!("menu" in parameters.properties));
  }
  const { parameters } = tools.get("cua_type");
  assert.ok(parameters.required.includes("replace"));
  assert.equal(parameters.properties.replace.const, true);
});

test("Windows and macOS keep their native operations after Linux registration", () => {
  for (const platform of ["win32", "darwin"]) {
    const tools = toolsFor(platform);
    assert.ok(tools.has("cua_screenshot"));
    assert.ok(tools.get("cua_press").parameters.properties.menu);
    assert.ok(tools.get("cua_click").parameters.properties.mayDisturb);
    assert.ok(!tools.get("cua_type").parameters.required.includes("replace"));
    for (const tool of tools.values()) assert.equal(tool.defaultActive, false);
  }
});
