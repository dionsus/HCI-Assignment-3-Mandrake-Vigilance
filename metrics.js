(() => {
  "use strict";

  const MIN_VALID_RT_MS = 100;
  const LAPSE_THRESHOLD_MS = 500;

  const CSV_HEADERS = Object.freeze([
    "session_id",
    "trial_number",
    "trial_type",
    "planned_isi_ms",
    "waiting_elapsed_ms",
    "stimulus_presented",
    "stimulus_onset_ms",
    "audio_trigger_ms",
    "response_timestamp_ms",
    "RT_ms",
    "response_class",
    "false_start",
    "anticipation",
    "lapse",
    "timeout",
    "valid_rt",
    "session_elapsed_ms",
    "timestamp",
    "session_status",
    "session_duration_ms",
  ]);

  function classifyResponse(rtMs) {
    if (!Number.isFinite(rtMs) || rtMs < 0) {
      throw new RangeError("Reaction time must be a finite, nonnegative number of milliseconds.");
    }
    if (rtMs < MIN_VALID_RT_MS) return "anticipation";
    if (rtMs < LAPSE_THRESHOLD_MS) return "normal";
    return "lapse";
  }

  function percentile(values, fraction) {
    if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) {
      throw new RangeError("Percentile fraction must be between 0 and 1.");
    }
    if (values.length === 0) return null;

    const sorted = [...values].sort((left, right) => left - right);
    // PERCENTILE.INC uses a zero-based rank with linear interpolation.
    const rank = (sorted.length - 1) * fraction;
    const lowerIndex = Math.floor(rank);
    const upperIndex = Math.ceil(rank);
    return sorted[lowerIndex] + (sorted[upperIndex] - sorted[lowerIndex]) * (rank - lowerIndex);
  }

  function mean(values) {
    if (values.length === 0) return null;
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  }

  function percent(numerator, denominator) {
    return denominator === 0 ? null : 100 * numerator / denominator;
  }

  function calculateMetrics(attempts) {
    let stimuliPresented = 0;
    const counts = { false_start: 0, anticipation: 0, normal: 0, lapse: 0, timeout: 0 };
    const validRTs = [];

    for (const attempt of attempts) {
      if (attempt.stimulus_presented) stimuliPresented += 1;
      counts[attempt.response_class] += 1;
      if (attempt.response_class === "normal" || attempt.response_class === "lapse") {
        validRTs.push(attempt.RT_ms);
      }
    }

    validRTs.sort((left, right) => left - right);
    const reciprocalRTs = validRTs.map((rtMs) => 1000 / rtMs);
    const normalReciprocalRTs = reciprocalRTs.slice(0, counts.normal);
    const validResponseTrials = validRTs.length;
    const tailSize = Math.ceil(validResponseTrials * 0.1);

    return {
      totalAttempts: attempts.length,
      stimuliPresented,
      validResponseTrials,
      normalResponses: counts.normal,
      errorTrials: counts.false_start + counts.anticipation + counts.lapse + counts.timeout,
      falseStarts: counts.false_start,
      anticipations: counts.anticipation,
      lapses: counts.lapse,
      timeouts: counts.timeout,
      meanReciprocalRT: mean(reciprocalRTs),
      meanReciprocalRT500: mean(normalReciprocalRTs),
      reciprocalRTVariability: validResponseTrials === 0
        ? null
        : percentile(reciprocalRTs, 0.9) - percentile(reciprocalRTs, 0.1),
      falseRTPercent: percent(counts.false_start + counts.anticipation, stimuliPresented),
      lapseRate: percent(counts.lapse, validResponseTrials),
      fastest10PercentReciprocalRT: mean(reciprocalRTs.slice(0, tailSize)),
      slowest10PercentReciprocalRT: mean(reciprocalRTs.slice(validResponseTrials - tailSize)),
    };
  }

  function csvField(value) {
    if (value == null) return "";
    if (typeof value === "boolean") return value ? "1" : "0";
    const field = String(value);
    return /[",\r\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field;
  }

  function serializeCSV(attempts) {
    const rows = attempts.map((attempt) => CSV_HEADERS.map((header) => csvField(attempt[header])).join(","));
    return [CSV_HEADERS.join(","), ...rows, ""].join("\r\n");
  }

  const api = { CSV_HEADERS, classifyResponse, percentile, calculateMetrics, serializeCSV };
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    globalThis.PVTMetrics = api;
  }
})();
