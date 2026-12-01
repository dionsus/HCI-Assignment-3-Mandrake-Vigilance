(function (root, factory) {
  "use strict";

  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./metrics.js"));
  } else {
    root.PVTGame = factory(root.PVTMetrics);
  }
})(globalThis, function (metrics) {
  "use strict";

  const SESSION_DURATION_MS = 180_000;
  const RESPONSE_TIMEOUT_MS = 10_000;
  const FEEDBACK_DURATION_MS = 500;

  const STATES = Object.freeze({
    WELCOME: "WELCOME",
    WAITING: "WAITING",
    STIMULUS_ACTIVE: "STIMULUS_ACTIVE",
    RESPONSE_FEEDBACK: "RESPONSE_FEEDBACK",
    FALSE_START_FEEDBACK: "FALSE_START_FEEDBACK",
    FINISHED: "FINISHED",
  });

  let sessionSequence = 0;

  function createGame({
    onUpdate = () => {},
    onStimulus = () => {},
    onStopStimulus = () => {},
    now = () => performance.now(),
    wallNow = () => Date.now(),
    random = Math.random,
    setTimer = (callback, delay) => setTimeout(callback, delay),
    clearTimer = (timer) => clearTimeout(timer),
    requestFrame = (callback) => requestAnimationFrame(callback),
    cancelFrame = (frame) => cancelAnimationFrame(frame),
    durationMs = SESSION_DURATION_MS,
  } = {}) {
    let state = STATES.WELCOME;
    let session = null;
    let attempts = [];
    let pending = null;
    let spaceHeld = false;
    let deadlineTimer = null;
    let phaseTimer = null;
    let frame = null;

    function getSnapshot() {
      return {
        state,
        session: session && {
          id: session.id,
          startedAt: session.startedAt,
          durationMs,
          status: session.status,
          interruptionReason: session.interruptionReason,
        },
        elapsedMs: session ? (session.endedAt ?? now()) - session.startedAtClock : 0,
        attempts: attempts.slice(),
        lastAttempt: attempts.at(-1) ?? null,
      };
    }

    function publishState(nextState) {
      state = nextState;
      onUpdate(getSnapshot());
    }

    function clearScheduledWork() {
      if (phaseTimer !== null) clearTimer(phaseTimer);
      if (deadlineTimer !== null) clearTimer(deadlineTimer);
      if (frame !== null) cancelFrame(frame);
      phaseTimer = null;
      deadlineTimer = null;
      frame = null;
    }

    function finish(status, reason = null) {
      session.endedAt = now();
      session.status = status;
      session.interruptionReason = reason;
      clearScheduledWork();
      if (state === STATES.STIMULUS_ACTIVE) onStopStimulus();
      pending = null;
      publishState(STATES.FINISHED);
    }

    function scheduleDeadline() {
      deadlineTimer = setTimer(() => {
        deadlineTimer = null;
        if (now() < session.deadline) {
          scheduleDeadline();
        } else if (state === STATES.WAITING) {
          finish("complete");
        }
        // An active trial and its feedback can finish after the deadline.
      }, Math.max(0, Math.ceil(session.deadline - now())));
    }

    function start() {
      if (state !== STATES.WELCOME) return false;
      const startedAtClock = now();
      const startedAtWall = new Date(wallNow()).getTime();
      session = {
        id: globalThis.crypto?.randomUUID?.() ?? `mandrake-${startedAtWall}-${++sessionSequence}`,
        startedAt: new Date(startedAtWall).toISOString(),
        startedAtClock,
        startedAtWall,
        deadline: startedAtClock + durationMs,
        endedAt: null,
        status: "running",
        interruptionReason: null,
      };
      scheduleDeadline();
      enterWaiting();
      return true;
    }

    function enterWaiting() {
      const waitingStartedAt = now();
      if (waitingStartedAt >= session.deadline) {
        finish("complete");
        return;
      }

      const plannedIsi = 1000 + random() * 2000;
      pending = { waitingStartedAt, plannedIsi, stimulusOnset: null, audioTrigger: null };
      publishState(STATES.WAITING);
      if (state !== STATES.WAITING) return;
      phaseTimer = setTimer(() => {
        phaseTimer = null;
        frame = requestFrame(presentStimulus);
      }, Math.max(0, Math.ceil(waitingStartedAt + plannedIsi - now())));
    }

    function presentStimulus() {
      frame = null;
      const onset = now();
      // Rendering may be delayed even after the scheduled wait has ended.
      if (onset >= session.deadline) {
        finish("complete");
        return;
      }

      pending.stimulusOnset = onset;
      publishState(STATES.STIMULUS_ACTIVE);
      if (state !== STATES.STIMULUS_ACTIVE) return;
      pending.audioTrigger = now();
      const audioStarted = onStimulus();
      if (state !== STATES.STIMULUS_ACTIVE) return;
      if (audioStarted === false) {
        finish("interrupted", "audio");
        return;
      }
      scheduleTimeout();
    }

    function scheduleTimeout() {
      const responseDeadline = pending.stimulusOnset + RESPONSE_TIMEOUT_MS;
      phaseTimer = setTimer(() => {
        phaseTimer = null;
        const timestamp = now();
        if (timestamp < responseDeadline) {
          scheduleTimeout();
        } else {
          recordAttempt("timeout", null, timestamp);
        }
      }, Math.max(0, Math.ceil(responseDeadline - now())));
    }

    function pressSpace(repeat = false, eventTimestamp) {
      const receivedAt = now();
      if (repeat || spaceHeld || session?.status !== "running") return false;
      spaceHeld = true;

      if (state === STATES.WAITING && receivedAt >= session.deadline) {
        finish("complete");
        return false;
      }
      if (state !== STATES.WAITING && state !== STATES.STIMULUS_ACTIVE) return false;

      // Compatible key timestamps share performance.now()'s time origin.
      const compatible = Number.isFinite(eventTimestamp) && eventTimestamp > 0 && eventTimestamp <= receivedAt;
      const responseTime = compatible ? eventTimestamp : receivedAt;
      if (responseTime < pending.waitingStartedAt) return false;

      if (state === STATES.WAITING) {
        recordAttempt("false_start", responseTime, responseTime);
      } else {
        const rt = responseTime - pending.stimulusOnset;
        if (rt < 0) {
          // A key event queued before onset reached us after the cue had already
          // started. The resulting attempt cannot represent either response class.
          finish("interrupted", "queued_input");
          return false;
        }
        if (rt >= RESPONSE_TIMEOUT_MS) {
          recordAttempt("timeout", null, receivedAt);
          return false;
        }
        recordAttempt(metrics.classifyResponse(rt), responseTime, responseTime);
      }
      return true;
    }

    function releaseSpace() {
      spaceHeld = false;
    }

    function recordAttempt(responseClass, responseTime, recordedAt) {
      if (phaseTimer !== null) clearTimer(phaseTimer);
      if (frame !== null) cancelFrame(frame);
      phaseTimer = null;
      frame = null;

      const onset = pending.stimulusOnset;
      const presented = onset !== null;
      if (presented) onStopStimulus();

      const elapsed = recordedAt - session.startedAtClock;
      attempts.push(Object.freeze({
        session_id: session.id,
        trial_number: attempts.length + 1,
        trial_type: "formal",
        planned_isi_ms: pending.plannedIsi,
        waiting_elapsed_ms: (onset ?? recordedAt) - pending.waitingStartedAt,
        stimulus_presented: presented,
        stimulus_onset_ms: onset,
        audio_trigger_ms: pending.audioTrigger,
        response_timestamp_ms: responseTime,
        RT_ms: presented && responseTime !== null ? responseTime - onset : null,
        response_class: responseClass,
        false_start: responseClass === "false_start",
        anticipation: responseClass === "anticipation",
        lapse: responseClass === "lapse",
        timeout: responseClass === "timeout",
        valid_rt: responseClass === "normal" || responseClass === "lapse",
        session_elapsed_ms: elapsed,
        timestamp: new Date(session.startedAtWall + elapsed).toISOString(),
      }));

      pending = null;
      const feedback = responseClass === "false_start" ? STATES.FALSE_START_FEEDBACK : STATES.RESPONSE_FEEDBACK;
      publishState(feedback);
      if (state !== feedback) return;
      phaseTimer = setTimer(() => {
        phaseTimer = null;
        enterWaiting();
      }, FEEDBACK_DURATION_MS);
    }

    function interrupt(reason = null) {
      if (session?.status !== "running") return;
      finish("interrupted", reason);
    }

    function reset() {
      clearScheduledWork();
      if (state === STATES.STIMULUS_ACTIVE) onStopStimulus();
      session = null;
      attempts = [];
      pending = null;
      releaseSpace();
      publishState(STATES.WELCOME);
    }

    return { start, pressSpace, releaseSpace, interrupt, reset, getSnapshot };
  }

  return { createGame, STATES, SESSION_DURATION_MS, RESPONSE_TIMEOUT_MS, FEEDBACK_DURATION_MS };
});
