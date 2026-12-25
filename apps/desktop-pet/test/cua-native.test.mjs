import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const source=readFileSync(new URL("../../../packages/local-daemon/native/CuaBridge.cs",import.meta.url),"utf8");
test("R115 single window capture only",()=>{
 assert.equal(source.includes("CopyFromScreen"),false);
 assert.ok(source.includes("!captured ||") && source.includes("PasswordScreenRects"));
});
test("R115 no physical pointer or clipboard fallback",()=>{
 for(const symbol of ["Clipboard.","SetCursorPos(","mouse_event(","GetForegroundWindow() == h || IsWindowVisible"]) assert.equal(source.includes(symbol),false,symbol);
});
test("R115 exact control and bound snapshot",()=>{
 for(const symbol of ["s_lastSnap == null","s_lastSnap.Hwnd != h","s_lastSnap.Pid != expectedPid","s_lastSnap.SnapshotId != snapshotId","SameRect(","CONTROL_AMBIGUOUS"]) assert.ok(source.includes(symbol),symbol);
 assert.equal(source.includes("partialMatch"),false);
});
test("R115 content readback and commit preconditions",()=>{
 for(const symbol of ["expectedValue","READBACK_MISMATCH","COMMIT_CHANGED","ATTACHMENT_UNVERIFIED","verified"]) assert.ok(source.includes(symbol),symbol);
});
test("redacted password names still reach the password safety gate",()=>{
 assert.ok(source.includes('targetName == "[PASSWORD_REDACTED]"'));
 assert.ok(source.includes('targetName = ""'));
 assert.ok(source.includes('"PASSWORD_FIELD_BLOCKED"'));
});
