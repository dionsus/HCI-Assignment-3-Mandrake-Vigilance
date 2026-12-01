"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createGame, STATES, SESSION_DURATION_MS, RESPONSE_TIMEOUT_MS } = require("../engine.js");

function makeClock() {
  let time = 0;
  let nextId = 0;
  const jobs = new Map();

  function schedule(callback, delay, isFrame = false) {
    const id = ++nextId;
    jobs.set(id, { callback, due: time + delay, isFrame });
    return id;
  }

  function advance(ms) {
    const until = time + ms;
    while (true) {
      const next = [...jobs].sort((a, b) => a[1].due - b[1].due)[0];
      if (!next || next[1].due > until) break;
      const [id, job] = next;
      jobs.delete(id);
      time = Math.max(time, job.due);
      job.callback();
    }
    time = until;
  }

  return {
    now: () => time,
    setTimer: schedule,
    clearTimer: (id) => jobs.delete(id),
    requestFrame: (callback) => schedule(callback, 16, true),
    cancelFrame: (id) => jobs.delete(id),
    advance,
    jump: (ms) => { time += ms; },
    runPendingFrame() {
      const [id, job] = [...jobs].find(([, job]) => job.isFrame);
      jobs.delete(id);
      job.callback();
    },
    pendingCount: () => jobs.size,
  };
}

function setup(options = {}) {
  const clock = makeClock();
  const audio = [];
  const states = [];
  const game = createGame({
    ...clock,
    wallNow: () => Date.UTC(2026, 0, 1),
    random: () => 0,
    onUpdate: (snapshot) => states.push([snapshot.state, clock.now()]),
    onStimulus: () => audio.push(["start", clock.now()]),
    onStopStimulus: () => audio.push(["stop", clock.now()]),
    ...options,
  });
  assert.equal(game.start(), true);
  return { clock, game, audio, states };
}

test("each wait independently samples the prescribed ISI, then shows and sounds the stimulus in one frame", () => {
  const samples = [0, 0.5, 0.9995];
  const { clock, game, audio, states } = setup({ random: () => samples.shift() });

  for (const plannedIsi of [1000, 2000, 2999]) {
    clock.advance(plannedIsi - 1);
    assert.equal(game.getSnapshot().state, STATES.WAITING);
    assert.equal(audio.length % 2, 0);

    clock.advance(1);
    assert.equal(game.getSnapshot().state, STATES.WAITING);
    clock.advance(16);
    assert.deepEqual(states.at(-1), [STATES.STIMULUS_ACTIVE, clock.now()]);
    assert.deepEqual(audio.at(-1), ["start", clock.now()]);

    clock.advance(250);
    assert.equal(game.pressSpace(), true);
    game.releaseSpace();
    const { lastAttempt } = game.getSnapshot();
    assert.equal(lastAttempt.planned_isi_ms, plannedIsi);
    assert.equal(lastAttempt.waiting_elapsed_ms, plannedIsi + 16);
    assert.equal(lastAttempt.RT_ms, 250);
    assert.equal(lastAttempt.trial_type, "formal");
    assert.equal(lastAttempt.stimulus_onset_ms, lastAttempt.audio_trigger_ms);
    assert.deepEqual(audio.at(-1), ["stop", clock.now()]);
    assert.equal(game.getSnapshot().state, STATES.RESPONSE_FEEDBACK);

    if (samples.length > 0) {
      clock.advance(499);
      assert.equal(game.getSnapshot().state, STATES.RESPONSE_FEEDBACK);
      clock.advance(1);
    }
  }
  assert.equal(game.getSnapshot().attempts.length, 3);
});

test("false starts cancel a queued frame, and held Space cannot be repeated across trials", () => {
  const { clock, game, audio } = setup();
  clock.advance(1005);
  assert.equal(game.pressSpace(), true);
  const snapshot = game.getSnapshot();
  assert.equal(snapshot.state, STATES.FALSE_START_FEEDBACK);
  assert.deepEqual(snapshot.lastAttempt, {
    session_id: snapshot.session.id,
    trial_number: 1,
    trial_type: "formal",
    planned_isi_ms: 1000,
    waiting_elapsed_ms: 1005,
    stimulus_presented: false,
    stimulus_onset_ms: null,
    audio_trigger_ms: null,
    response_timestamp_ms: 1005,
    RT_ms: null,
    response_class: "false_start",
    false_start: true,
    anticipation: false,
    lapse: false,
    timeout: false,
    valid_rt: false,
    session_elapsed_ms: 1005,
    timestamp: "2026-01-01T00:00:01.005Z",
  });

  clock.advance(500);
  assert.deepEqual(audio, []);
  assert.equal(game.pressSpace(true), false);
  assert.equal(game.pressSpace(), false);
  clock.advance(1016 + 200);
  assert.equal(game.pressSpace(true), false);
  assert.equal(game.pressSpace(), false);
  assert.equal(game.getSnapshot().attempts.length, 1);
  game.releaseSpace();
  assert.equal(game.pressSpace(), true);
  assert.equal(game.getSnapshot().lastAttempt.response_class, "normal");
  game.releaseSpace();
  assert.equal(game.pressSpace(), false);
  assert.equal(game.getSnapshot().attempts.length, 2);
});

test("uses compatible keydown timestamps and classifies anticipation and lapse at the expected bounds", () => {
  const { clock, game } = setup();
  clock.advance(1016 + 100);
  game.pressSpace(false, clock.now() - 1);
  game.releaseSpace();
  const anticipation = game.getSnapshot().lastAttempt;
  assert.equal(anticipation.RT_ms, 99);
  assert.equal(anticipation.response_class, "anticipation");
  assert.equal(anticipation.valid_rt, false);

  clock.advance(500 + 1016 + 500);
  game.pressSpace(false, Date.UTC(2026, 0, 1));
  const lapse = game.getSnapshot().lastAttempt;
  assert.equal(lapse.RT_ms, 500);
  assert.equal(lapse.response_class, "lapse");
  assert.equal(lapse.valid_rt, true);
});

test("queued pre-onset input that arrives after the cue interrupts the session", () => {
  const { clock, game, audio } = setup();
  clock.advance(1016);
  assert.equal(game.pressSpace(false, 1015), false);
  const snapshot = game.getSnapshot();
  assert.equal(snapshot.state, STATES.FINISHED);
  assert.equal(snapshot.session.status, "interrupted");
  assert.equal(snapshot.session.interruptionReason, "queued_input");
  assert.deepEqual(snapshot.attempts, []);
  assert.deepEqual(audio, [["start", 1016], ["stop", 1016]]);
  assert.equal(clock.pendingCount(), 0);
});

test("an unavailable audio cue interrupts without recording a visual-only trial", () => {
  const { clock, game } = setup({ onStimulus: () => false });
  clock.advance(1016);
  const snapshot = game.getSnapshot();
  assert.equal(snapshot.session.status, "interrupted");
  assert.equal(snapshot.session.interruptionReason, "audio");
  assert.deepEqual(snapshot.attempts, []);
  assert.equal(clock.pendingCount(), 0);
});

test("timeouts leave RT and response timestamp empty, including when the timer is delayed", () => {
  const { clock, game, audio } = setup();
  clock.advance(1016 + RESPONSE_TIMEOUT_MS - 1);
  assert.equal(game.getSnapshot().state, STATES.STIMULUS_ACTIVE);
  clock.advance(1);
  assert.equal(game.getSnapshot().lastAttempt.response_class, "timeout");
  assert.equal(game.getSnapshot().lastAttempt.RT_ms, null);
  assert.equal(game.getSnapshot().lastAttempt.response_timestamp_ms, null);

  clock.advance(500 + 1016);
  clock.jump(RESPONSE_TIMEOUT_MS + 3);
  assert.equal(game.pressSpace(), false);
  assert.equal(game.getSnapshot().lastAttempt.response_class, "timeout");
  assert.equal(game.getSnapshot().lastAttempt.stimulus_presented, true);
  assert.equal(game.getSnapshot().lastAttempt.valid_rt, false);
  assert.deepEqual(audio.at(-1), ["stop", clock.now()]);
  clock.advance(0);
  assert.equal(game.getSnapshot().attempts.length, 2);
});

test("the default session lasts 180 seconds and permits the active final trial to finish", () => {
  const { clock, game, audio } = setup();
  assert.equal(SESSION_DURATION_MS, 180000);
  assert.equal(game.getSnapshot().session.durationMs, 180000);
  clock.advance(179999);
  assert.equal(game.getSnapshot().session.status, "running");
  clock.advance(1);
  assert.equal(game.getSnapshot().state, STATES.STIMULUS_ACTIVE);
  clock.advance(100);
  assert.equal(game.pressSpace(), true);
  assert.equal(game.getSnapshot().lastAttempt.response_class, "lapse");
  clock.advance(500);
  const complete = game.getSnapshot();
  assert.equal(complete.state, STATES.FINISHED);
  assert.equal(complete.session.status, "complete");
  assert.ok(complete.elapsedMs >= 180000);
  assert.equal(clock.pendingCount(), 0);
  const audioCount = audio.length;
  clock.advance(10000);
  assert.equal(audio.length, audioCount);
  assert.equal(game.getSnapshot().elapsedMs, complete.elapsedMs);
});

test("a frame that runs at the session deadline cannot present another stimulus", () => {
  const { clock, game, audio } = setup({ durationMs: 1016 });
  clock.advance(1000);
  clock.jump(16);
  clock.runPendingFrame();
  const snapshot = game.getSnapshot();
  assert.equal(snapshot.state, STATES.FINISHED);
  assert.equal(snapshot.session.status, "complete");
  assert.equal(snapshot.elapsedMs, 1016);
  assert.equal(snapshot.attempts.length, 0);
  assert.deepEqual(audio, []);
  assert.equal(clock.pendingCount(), 0);
});

test("interruption stops audio, preserves completed attempts, and restart cancels scheduled work", () => {
  const { clock, game, audio } = setup();
  clock.advance(100);
  game.pressSpace();
  game.releaseSpace();
  clock.advance(500 + 1016);
  assert.equal(game.getSnapshot().state, STATES.STIMULUS_ACTIVE);
  const firstSession = game.getSnapshot().session.id;
  game.interrupt();
  assert.deepEqual(audio, [["start", 1616], ["stop", 1616]]);
  assert.equal(game.getSnapshot().session.status, "interrupted");
  assert.equal(game.getSnapshot().attempts.length, 1);
  assert.equal(clock.pendingCount(), 0);

  game.reset();
  assert.equal(game.getSnapshot().state, STATES.WELCOME);
  assert.equal(game.getSnapshot().session, null);
  game.start();
  assert.notEqual(game.getSnapshot().session.id, firstSession);
  assert.deepEqual(game.getSnapshot().attempts, []);
  clock.advance(1000);
  game.reset();
  clock.advance(200000);
  assert.equal(clock.pendingCount(), 0);
  assert.equal(audio.length, 2);
});
