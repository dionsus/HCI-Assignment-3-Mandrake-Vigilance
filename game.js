(() => {
  "use strict";

  const { STATES, SESSION_DURATION_MS } = PVTGame;
  const audio = MandrakeAudio.createAudio();
  const storageKey = "mandrake-vigilance-session-v1";
  const $ = (id) => document.getElementById(id);

  const experiment = $("experiment");
  const welcome = $("welcome");
  const hud = $("game-hud");
  const stage = $("stage");
  const feedback = $("feedback");
  const volume = $("volume");
  const start = $("start-button");
  const testSound = $("test-sound");
  const audioStatus = $("audio-status");
  const results = $("results");
  const chart = $("chart");
  const images = [$("mandrake-waiting"), $("mandrake-stimulus")];
  const elapsed = $("elapsed");
  const elapsedText = elapsed.firstChild;

  let elapsedTicker = null;
  let lastRenderedSecond = -1;
  let lastSaved = null;
  let resultSnapshot = null;

  const game = PVTGame.createGame({
    onUpdate: renderGame,
    onStimulus() {
      try {
        return audio.startScream();
      } catch {
        return false;
      }
    },
    onStopStimulus: audio.stop,
  });

  function readSession() {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey));
      return saved?.session?.id && Array.isArray(saved.attempts) ? saved : null;
    } catch {
      return null;
    }
  }

  function save(snapshot) {
    try {
      if (snapshot?.session) {
        localStorage.setItem(storageKey, JSON.stringify({
          session: snapshot.session,
          attempts: snapshot.attempts,
          elapsedMs: snapshot.elapsedMs,
        }));
      } else {
        localStorage.removeItem(storageKey);
      }
    } catch {
      // Downloads still work when browser settings deny local storage.
    }
  }

  function setVolume() {
    audio.setVolume(Number(volume.value) / 100);
    $("volume-value").value = volume.value + "%";
  }

  function setAudioControlsBusy(busy) {
    start.disabled = busy;
    testSound.disabled = busy;
  }

  function formatClock(ms) {
    const seconds = Math.floor(ms / 1000);
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  }

  function updateElapsed(snapshot = game.getSnapshot()) {
    const bounded = Math.min(snapshot.elapsedMs, SESSION_DURATION_MS);
    const second = Math.floor(bounded / 1000);
    if (second === lastRenderedSecond) return;
    elapsedText.textContent = formatClock(bounded) + " ";
    lastRenderedSecond = second;
  }

  function stopTicker() {
    if (elapsedTicker !== null) clearInterval(elapsedTicker);
    elapsedTicker = null;
    lastRenderedSecond = -1;
  }

  function displayAttempt(attempt, snapshot) {
    $("attempt-count").textContent = String(attempt.trial_number);
    if (attempt.false_start) {
      $("false-starts").textContent = String(snapshot.attempts.filter((row) => row.false_start).length);
      feedback.textContent = "Too Early";
      audio.playEarly();
      return;
    }
    if (attempt.timeout) {
      feedback.textContent = "No Response";
      return;
    }
    const label = attempt.RT_ms.toFixed(1) + " ms";
    $("last-rt").textContent = label;
    feedback.textContent = attempt.anticipation ? label + " · Anticipation" : label;
    stage.classList.add("is-casting");
    audio.playCast();
  }

  function renderGame(snapshot) {
    const { state, session, lastAttempt } = snapshot;
    const previous = document.body.dataset.state;
    document.body.dataset.state = state;

    // Keep stimulus-onset rendering synchronous and minimal before audio starts.
    if (state === STATES.STIMULUS_ACTIVE) return;

    stage.classList.remove("is-casting");
    feedback.textContent = "";

    if (state === STATES.FINISHED) {
      stopTicker();
      audio.stop();
      save(snapshot);
      showResults(snapshot);
    } else if (state === STATES.WELCOME) {
      stopTicker();
      audio.stop();
      results.hidden = true;
      experiment.hidden = false;
      experiment.classList.remove("is-running");
      hud.hidden = true;
      welcome.hidden = false;
      audioStatus.textContent = "";
      setAudioControlsBusy(false);
      lastSaved = null;
      start.focus();
    } else if (previous === STATES.WELCOME) {
      experiment.classList.add("is-running");
      welcome.hidden = true;
      hud.hidden = false;
      $("attempt-count").textContent = "0";
      $("false-starts").textContent = "0";
      $("last-rt").textContent = "—";
      updateElapsed(snapshot);
      elapsedTicker = setInterval(updateElapsed, 250);
      window.scrollTo(0, 0);
    } else if (state === STATES.FALSE_START_FEEDBACK || state === STATES.RESPONSE_FEEDBACK) {
      displayAttempt(lastAttempt, snapshot);
    }
    if (session?.status === "running" && lastSaved !== snapshot.attempts.length) {
      save(snapshot);
      lastSaved = snapshot.attempts.length;
    }
  }

  function number(value, digits, unit) {
    return value === null ? "N/A" : value.toFixed(digits) + unit;
  }

  function showResults(snapshot) {
    resultSnapshot = snapshot;
    const complete = snapshot.session.status === "complete";
    const data = PVTMetrics.calculateMetrics(snapshot.attempts);
    const title = $("result-title");
    title.textContent = complete ? "Session Complete" : "Session Interrupted";
    const interruptionMessages = {
      audio: "Audio became unavailable.",
      queued_input: "The browser delivered a key press after the stimulus had already appeared.",
      hidden: "The experiment tab left the foreground.",
      blur: "The experiment window lost focus.",
      navigation: "The experiment page was closed or reloaded.",
    };
    const reason = interruptionMessages[snapshot.session.interruptionReason];
    $("result-note").textContent = complete
      ? "Review your three-minute vigilance session and download the raw trial data."
      : (reason ? reason + " " : "")
        + "These are partial results. Save any data you need, then restart for a full session.";
    const statistics = [
      ["Total Attempts", data.totalAttempts],
      ["Stimuli Presented", data.stimuliPresented],
      ["Valid Response Trials", data.validResponseTrials],
      ["Normal Responses", data.normalResponses],
      ["Error Trials", data.errorTrials],
      ["False Starts", data.falseStarts],
      ["Anticipations", data.anticipations],
      ["Lapses", data.lapses],
      ["Timeouts", data.timeouts],
      ["Session Duration", (snapshot.elapsedMs / 1000).toFixed(2) + " s"],
    ];

    $("statistics").replaceChildren(...statistics.map(([label, value]) => {
      const item = document.createElement("div");
      const name = document.createElement("dt");
      const count = document.createElement("dd");
      name.textContent = label;
      count.textContent = value;
      item.append(name, count);
      return item;
    }));

    const speed = (value) => number(value, 3, " s⁻¹");
    const percent = (value) => number(value, 2, "%");
    const cards = [
      ["mean", "Mean Reciprocal RT", speed(data.meanReciprocalRT), "Overall response speed for measured RTs of 100 ms or more."],
      ["no-lapses", "Mean Reciprocal RT (1/RT500)", speed(data.meanReciprocalRT500), "Response speed for RTs from 100 ms to under 500 ms."],
      ["variability", "Reciprocal RT Variability", speed(data.reciprocalRTVariability), "P90 minus P10 of reciprocal response speeds."],
      ["false", "False RT", percent(data.falseRTPercent), "False starts plus reactions under 100 ms, divided by stimuli presented."],
      ["lapses", "Lapses", data.lapses + " (" + percent(data.lapseRate) + ")", "Responses of 500 ms or longer as a share of valid responses."],
      ["fastest", "Fastest 10% Reciprocal RT", speed(data.fastest10PercentReciprocalRT), "Average reciprocal speed of the fastest tenth of valid responses."],
      ["slowest", "Slowest 10% Reciprocal RT", speed(data.slowest10PercentReciprocalRT), "Average reciprocal speed of the slowest tenth of valid responses."],
    ];

    $("metrics").replaceChildren(...cards.map(([id, label, value, description]) => {
      const card = document.createElement("article");
      card.className = "metric";
      const heading = document.createElement("h4");
      const reading = document.createElement("p");
      const explanation = document.createElement("p");
      heading.textContent = label;
      reading.id = "metric-" + id;
      reading.className = "metric-value";
      reading.textContent = value;
      explanation.textContent = description;
      card.append(heading, reading, explanation);
      return card;
    }));

    experiment.hidden = true;
    results.hidden = false;
    drawChart();
    if (!document.hidden) {
      title.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  }

  const svgNamespace = "http://www.w3.org/2000/svg";

  function addMark(svg, tag, attrs, text) {
    const node = document.createElementNS(svgNamespace, tag);
    for (const [key, value] of Object.entries(attrs)) {
      node.setAttribute(key, value);
    }
    if (text !== undefined) node.textContent = text;
    svg.append(node);
    return node;
  }

  function drawChart() {
    if (!resultSnapshot || results.hidden) return;
    const rows = resultSnapshot.attempts;
    const measured = rows.filter((row) => Number.isFinite(row.RT_ms));
    const width = Math.max(220, Math.round(chart.clientWidth));
    const height = width < 460 ? 222 : 265;
    const left = 58;
    const right = width - 20;
    const top = 22;
    const bottom = height - 43;
    const lastTrial = Math.max(1, rows.length);
    const maxReaction = Math.max(1000, ...measured.map((row) => row.RT_ms));
    const step = maxReaction > 4000 ? 2500 : maxReaction > 1500 ? 1000 : 250;
    const ceiling = Math.ceil(maxReaction / step) * step;
    const horizontal = (trial) => lastTrial === 1
      ? (left + right) / 2
      : left + (right - left) * (trial - 1) / (lastTrial - 1);
    const vertical = (ms) => bottom - (bottom - top) * ms / ceiling;

    const svg = document.createElementNS(svgNamespace, "svg");
    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", "Reaction times by trial. Dashed reference line at 500 milliseconds.");
    for (let tick = 0; tick <= ceiling; tick += step) {
      const y = vertical(tick);
      addMark(svg, "line", { x1: left, x2: right, y1: y, y2: y, class: "grid-line" });
      addMark(svg, "text", { x: left - 8, y: y + 4, "text-anchor": "end" }, tick);
    }

    const numberOfTicks = width < 460 ? 4 : 7;
    const tickTrials = new Set(Array.from({ length: numberOfTicks }, (_, index) => (
      Math.round(1 + index * (lastTrial - 1) / (numberOfTicks - 1))
    )));
    for (const trial of tickTrials) {
      const x = horizontal(trial);
      addMark(svg, "text", { x, y: bottom + 18, "text-anchor": "middle" }, trial);
    }
    addMark(svg, "path", { d: "M" + left + " " + top + "V" + bottom + "H" + right, class: "axis-line", fill: "none" });
    addMark(svg, "text", { x: (left + right) / 2, y: height - 3, "text-anchor": "middle" }, "Trial Number");
    addMark(svg, "text", { x: 15, y: (top + bottom) / 2, transform: "rotate(-90 15 " + (top + bottom) / 2 + ")", "text-anchor": "middle" }, "Reaction Time (ms)");

    const thresholdY = vertical(500);
    addMark(svg, "line", { x1: left, x2: right, y1: thresholdY, y2: thresholdY, class: "threshold" });
    addMark(svg, "text", { x: right, y: thresholdY - 6, "text-anchor": "end", class: "threshold-label" }, "Lapse threshold · 500 ms");
    if (!measured.length) {
      addMark(svg, "text", { x: (left + right) / 2, y: top + 19, "text-anchor": "middle" }, "No measured reaction times");
    }
    for (const row of measured) {
      const point = addMark(svg, "circle", {
        cx: horizontal(row.trial_number),
        cy: vertical(row.RT_ms),
        r: 4,
        class: "point " + row.response_class,
      });
      addMark(point, "title", {}, "Trial " + row.trial_number + " · " + row.RT_ms.toFixed(1) + " ms · " + row.response_class);
    }
    chart.replaceChildren(svg);
  }

  function downloadCSV() {
    if (!resultSnapshot) return;
    const { session, attempts, elapsedMs } = resultSnapshot;
    const content = PVTMetrics.serializeCSV(attempts.map((attempt) => ({
      ...attempt,
      session_status: session.status,
      session_duration_ms: elapsedMs,
    })));
    downloadFile(content, "text/csv", ".csv");
  }

  function downloadSummary() {
    if (!resultSnapshot) return;
    const { session, attempts, elapsedMs } = resultSnapshot;
    const content = JSON.stringify({
      session_id: session.id,
      started_at: session.startedAt,
      session_status: session.status,
      target_duration_ms: session.durationMs,
      session_duration_ms: elapsedMs,
      interruption_reason: session.interruptionReason,
      metrics: PVTMetrics.calculateMetrics(attempts),
    }, null, 2);
    downloadFile(content, "application/json", "_summary.json");
  }

  function downloadFile(content, mimeType, suffix) {
    const filename = resultSnapshot.session.startedAt.slice(0, 19)
      .replace("T", "_").replaceAll(":", "-");
    const url = URL.createObjectURL(new Blob([content], { type: mimeType + ";charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "mandrake_pvt_" + filename + suffix;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function interrupt(reason) {
    if (game.getSnapshot().session?.status !== "running") return;
    game.interrupt(reason);
  }

  volume.addEventListener("input", setVolume);
  setVolume();

  testSound.addEventListener("click", async () => {
    setAudioControlsBusy(true);
    audioStatus.textContent = "";
    try {
      await audio.testSound();
    } catch {
      audioStatus.textContent = "Sound is unavailable. Check your browser audio settings and try again.";
    } finally {
      setAudioControlsBusy(false);
    }
  });

  start.addEventListener("click", async () => {
    setAudioControlsBusy(true);
    audioStatus.textContent = "";
    try {
      await audio.enable();
    } catch {
      audioStatus.textContent = "The experiment needs audio. Check your browser audio settings and try again.";
      setAudioControlsBusy(false);
      return;
    }
    try {
      await Promise.all(images.map((image) => image.decode()));
    } catch {
      audioStatus.textContent = "The Mandrake images could not load. Check that the asset files are in the project folder.";
      setAudioControlsBusy(false);
      return;
    }
    audio.stop();
    if (document.hidden || !document.hasFocus()) {
      audioStatus.textContent = "Return to this window, then select Start Experiment.";
      setAudioControlsBusy(false);
      return;
    }
    game.start();
  });

  document.addEventListener("keydown", (event) => {
    if (event.code !== "Space" || !experiment.classList.contains("is-running") || experiment.hidden) return;
    event.preventDefault();
    game.pressSpace(event.repeat, event.timeStamp);
  });
  document.addEventListener("keyup", (event) => {
    if (event.code === "Space") game.releaseSpace();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) interrupt("hidden");
  });
  window.addEventListener("blur", () => interrupt("blur"));
  window.addEventListener("pagehide", () => interrupt("navigation"));
  window.addEventListener("resize", drawChart);
  $("download-csv").addEventListener("click", downloadCSV);
  $("download-summary").addEventListener("click", downloadSummary);

  $("restart-button").addEventListener("click", () => {
    if (!window.confirm("Discard these results and return to the experiment instructions?")) return;
    save(null);
    resultSnapshot = null;
    game.reset();
  });

  const saved = readSession();
  if (saved) {
    if (saved.session.status === "running") {
      saved.session.status = "interrupted";
      saved.session.interruptionReason = "navigation";
      save(saved);
    }
    document.body.dataset.state = STATES.FINISHED;
    showResults(saved);
  }
})();
