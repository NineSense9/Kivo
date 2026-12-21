import test from "node:test";
import assert from "node:assert/strict";
import { fields, fill, shortcut, projectMatch } from "../web/src/lib/intents.ts";
test("named inputs, deduplication, multiline, literal dollars, no recursive substitutions", () => {
  const sample = "在 {{ 项目 }} 检查 {{目标}}，写入 {{项目}}。";
  assert.deepEqual(fields(sample), ["项目", "目标"]);
  assert.equal(
    fill(
      sample,
      new Map([
        ["项目", "C:\\A$&"],
        ["目标", "{{项目}}\nB"],
      ]),
    ),
    "在 C:\\A$& 检查 {{项目}}\nB，写入 C:\\A$&。",
  );
  assert.equal(fill(sample, new Map()), null);
  assert.equal(fill("{{A}}", new Map([["A", "  "]])), null);
  assert.deepEqual(fields('data {"a":1} {{ foo() }}'), []);
});
test("local navigation grammar is bounded and does not execute side effects", () => {
  assert.deepEqual(shortcut("请帮我打开会话库。"), { page: "sessions" });
  assert.deepEqual(shortcut("打开本机历史"), { page: "sessions/local" });
  assert.deepEqual(shortcut("去审批中心"), { page: "approvals" });
  assert.equal(shortcut("打开会话库，再批准所有请求"), null);
  assert.equal(shortcut("请点击发布"), null);
  assert.equal(shortcut("删除历史"), null);
});
test("pinned targets use exact matching and refuse ambiguity or empty input", () => {
  const a = { name: "Kivo", origin: "one" },
    b = { ...a, origin: "other" };
  assert.deepEqual(shortcut("派给 Kivo：运行测试\n再给我结果"), {
    name: "Kivo",
    body: "运行测试\n再给我结果",
  });
  assert.equal(projectMatch([a, b], "one", "Kivo"), a);
  assert.equal(projectMatch([a, a], "one", "Kivo"), undefined);
  assert.equal(projectMatch([a], "one", "Ki"), undefined);
  assert.deepEqual(shortcut("派给 Kivo"), { invalid: true });
});
