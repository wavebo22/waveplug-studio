import { test } from "node:test";
import assert from "node:assert/strict";
import { toMenuNodes } from "../src/core/overlay/menuNodes.ts";

test("toMenuNodes: panel menu rows as the helper's menu", () => {
  let ran = "";
  const m = toMenuNodes([
    { heading: "选择" }, "-",
    { label: "全部", hint: "Ctrl+A", run: () => { ran = "all"; } },
    "-", "-",
    { label: "子", children: [{ label: "隐藏", enabled: false, run: () => { ran = "hidden"; } }] },
    { label: "快捷键", checked: true, run: () => { ran = "keys"; } },
    "-",
  ])!;
  assert.equal(m.title, "选择");
  assert.deepEqual(m.nodes, [
    { id: "0", label: "全部", hint: "Ctrl+A", enabled: true, checked: undefined },
    { separator: true },
    { label: "子", children: [{ id: "1", label: "隐藏", hint: undefined, enabled: false, checked: undefined }] },
    { id: "2", label: "快捷键", hint: undefined, enabled: true, checked: true },
  ]);
  m.runs[2](); assert.equal(ran, "keys");
  // colour squares stay in the panel
  assert.equal(toMenuNodes([{ swatches: [] }, { label: "x", run: () => {} }]), null);
});
