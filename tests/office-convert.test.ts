import assert from "node:assert/strict";
import { test } from "node:test";
import { officeKindOf } from "../src/integrations/office-convert.ts";

test("Office：按 MIME 识别 docx/xlsx/pptx，其它明确返回 undefined", () => {
  assert.equal(
    officeKindOf("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    "docx",
  );
  assert.equal(
    officeKindOf("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    "xlsx",
  );
  assert.equal(
    officeKindOf("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
    "pptx",
  );
  assert.equal(officeKindOf("application/pdf"), undefined);
});
