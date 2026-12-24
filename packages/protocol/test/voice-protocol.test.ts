import test from "node:test";
import assert from "node:assert/strict";
import {
  createInitialVoiceControlState,
  evaluateSemanticEot,
  reduceVoiceControl,
} from "../src/voice.js";

test("v0.7.0 Semantic EoT protects mid-thought pauses and ignores short backchannels", () => {
  // Short listener feedback must be flagged as backchannel (never falsely interrupts assistant)
  const back = evaluateSemanticEot("嗯嗯", 700, "balanced");
  assert.equal(back.kind, "backchannel");
  assert.equal(back.ignoreAsBargeIn, true);

  // Incomplete trailing clause extends grace window beyond base 1000ms
  const midThought = evaluateSemanticEot("帮我把那个但是", 1100, "balanced");
  assert.equal(midThought.kind, "incomplete");
  assert.equal(midThought.shouldFinalize, false);
  assert.ok(midThought.recommendedWaitMs >= 1500);

  // Once grace window elapses, even incomplete utterance finalizes cleanly
  const timedOut = evaluateSemanticEot("帮我把那个但是", 1700, "balanced");
  assert.equal(timedOut.shouldFinalize, true);

  // Clear complete Chinese question finalizes promptly
  const done = evaluateSemanticEot("台式机上的任务跑完了吗？", 850, "balanced");
  assert.equal(done.kind, "complete");
  assert.equal(done.shouldFinalize, true);
  assert.equal(done.ignoreAsBargeIn, false);
});

test("v0.7.0 3-way decoupling guarantees barge-in != hangup != cancel background task", () => {
  let state = createInitialVoiceControlState(["task-agy-1"]);
  state = reduceVoiceControl(state, { type: "CALL_START" });
  state = reduceVoiceControl(state, { type: "TASK_STARTED", taskId: "task-dsh-2" });
  state = reduceVoiceControl(state, { type: "TURN_START", turnId: "turn-1" });
  state = reduceVoiceControl(state, { type: "SPEECH_STATE", speechState: "speaking" });

  // 1. Voice barge-in cancels speech ONLY; call stays connected, both background tasks survive
  state = reduceVoiceControl(state, { type: "BARGE_IN" });
  assert.equal(state.callConnected, true);
  assert.equal(state.speechState, "listening");
  assert.equal(state.activeTurnId, null);
  assert.equal(state.bargeInCount, 1);
  assert.deepEqual(state.activeBackgroundTasks, ["task-agy-1", "task-dsh-2"]);

  // 2. Hangup disconnects call ONLY; background tasks remain completely untouched
  state = reduceVoiceControl(state, { type: "HANGUP" });
  assert.equal(state.callConnected, false);
  assert.equal(state.speechState, "idle");
  assert.deepEqual(state.activeBackgroundTasks, ["task-agy-1", "task-dsh-2"]);

  // 3. Explicit task cancel removes ONLY the named task
  state = reduceVoiceControl(state, { type: "EXPLICIT_CANCEL_TASK", taskId: "task-agy-1" });
  assert.deepEqual(state.activeBackgroundTasks, ["task-dsh-2"]);
});
