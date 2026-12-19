import { describe, expect, test } from "vitest";
import { parsePatch } from "../src/shared/diff.ts";
const patch = `diff --git a/calc.py b/calc.py
index 111..222 100644
--- a/calc.py
+++ b/calc.py
@@ -1,3 +1,4 @@
 def add(a, b):
-    return a - b
+    return a + b
+    # fixed
 end
diff --git a/img.png b/img.png
Binary files a/img.png and b/img.png differ
`;
describe("unified diff parsing", () => {
  test("line numbers follow old and new sides and counts match", () => {
    const [f] = parsePatch(patch); expect(f).toMatchObject({ path: "calc.py", added: 2, removed: 1, binary: false });
    expect(f!.hunks[0]!.lines.map((l) => [l.type, l.oldNo, l.newNo])).toEqual([["ctx", 1, 1], ["del", 2, undefined], ["add", undefined, 2], ["add", undefined, 3], ["ctx", 3, 4]]);
  });
  test("a binary file is flagged and has no hunks; empty input gives nothing", () => {
    expect(parsePatch(patch)[1]).toMatchObject({ path: "img.png", binary: true, hunks: [] }); expect(parsePatch("")).toEqual([]);
  });
});
