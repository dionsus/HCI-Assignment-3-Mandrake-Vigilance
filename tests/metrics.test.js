"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { CSV_HEADERS, classifyResponse, percentile, calculateMetrics, serializeCSV } = require("../metrics.js");

function response(rtMs) {
  return { stimulus_presented: true, RT_ms: rtMs, response_class: classifyResponse(rtMs) };
}

const falseStart = { stimulus_presented: false, RT_ms: null, response_class: "false_start" };
const timeout = { stimulus_presented: true, RT_ms: null, response_class: "timeout" };

function closeTo(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} differs from ${expected}`);
}

test("computes all seven metrics for the lecture reference data", () => {
  const metrics = calculateMetrics([200, 250, 400, 500, 1000].map(response));

  closeTo(metrics.meanReciprocalRT, 2.9);
  closeTo(metrics.meanReciprocalRT500, 3.833333333333333);
  closeTo(metrics.reciprocalRTVariability, 3.2);
  assert.equal(metrics.falseRTPercent, 0);
  assert.equal(metrics.lapses, 2);
  assert.equal(metrics.lapseRate, 40);
  assert.equal(metrics.fastest10PercentReciprocalRT, 5);
  assert.equal(metrics.slowest10PercentReciprocalRT, 1);
});

test("classifies the 100 ms and 500 ms boundaries without rounding", () => {
  assert.equal(classifyResponse(0), "anticipation");
  assert.equal(classifyResponse(99), "anticipation");
  assert.equal(classifyResponse(99.999), "anticipation");
  assert.equal(classifyResponse(100), "normal");
  assert.equal(classifyResponse(499), "normal");
  assert.equal(classifyResponse(499.999), "normal");
  assert.equal(classifyResponse(500), "lapse");
  assert.throws(() => classifyResponse(null), RangeError);
  assert.throws(() => classifyResponse(-1), RangeError);
});

test("counts events and uses actual stimulus presentations for the False RT denominator", () => {
  const attempts = [falseStart, falseStart, response(99), response(100), response(499), response(500), timeout];
  const metrics = calculateMetrics(attempts);

  assert.equal(metrics.totalAttempts, 7);
  assert.equal(metrics.stimuliPresented, 5);
  assert.equal(metrics.validResponseTrials, 3);
  assert.equal(metrics.normalResponses, 2);
  assert.equal(metrics.errorTrials, 5);
  assert.equal(metrics.falseStarts, 2);
  assert.equal(metrics.anticipations, 1);
  assert.equal(metrics.lapses, 1);
  assert.equal(metrics.timeouts, 1);
  assert.equal(metrics.falseRTPercent, 60);
  closeTo(metrics.lapseRate, 100 / 3);
  closeTo(metrics.meanReciprocalRT, (10 + 1000 / 499 + 2) / 3);
  closeTo(metrics.meanReciprocalRT500, (10 + 1000 / 499) / 2);
});

test("does not cap the specified False RT formula at 100 percent", () => {
  const metrics = calculateMetrics([falseStart, falseStart, response(99)]);
  assert.equal(metrics.falseRTPercent, 300);
});

test("returns null for missing values and zero for actual event counts", () => {
  const empty = calculateMetrics([]);
  const onlyFalseStarts = calculateMetrics([falseStart]);
  const onlyTimeout = calculateMetrics([timeout]);

  assert.equal(empty.totalAttempts, 0);
  assert.equal(empty.errorTrials, 0);
  assert.equal(empty.stimuliPresented, 0);
  assert.equal(empty.validResponseTrials, 0);
  assert.equal(empty.lapses, 0);
  assert.equal(empty.meanReciprocalRT, null);
  assert.equal(empty.meanReciprocalRT500, null);
  assert.equal(empty.reciprocalRTVariability, null);
  assert.equal(empty.falseRTPercent, null);
  assert.equal(empty.lapseRate, null);
  assert.equal(empty.fastest10PercentReciprocalRT, null);
  assert.equal(empty.slowest10PercentReciprocalRT, null);
  assert.equal(onlyFalseStarts.falseRTPercent, null);
  assert.equal(onlyTimeout.falseRTPercent, 0);
  assert.equal(onlyTimeout.meanReciprocalRT, null);
});

test("handles one valid RT and excludes a lone lapse from 1/RT500", () => {
  const metrics = calculateMetrics([response(500)]);
  assert.equal(metrics.meanReciprocalRT, 2);
  assert.equal(metrics.meanReciprocalRT500, null);
  assert.equal(metrics.reciprocalRTVariability, 0);
  assert.equal(metrics.lapses, 1);
  assert.equal(metrics.lapseRate, 100);
  assert.equal(metrics.fastest10PercentReciprocalRT, 2);
  assert.equal(metrics.slowest10PercentReciprocalRT, 2);
});

test("uses a rounded-up 10 percent count for both reciprocal RT tails", () => {
  const metrics = calculateMetrics(Array.from({ length: 11 }, (_, index) => response(100 + 100 * index)));
  assert.equal(metrics.fastest10PercentReciprocalRT, (10 + 5) / 2);
  closeTo(metrics.slowest10PercentReciprocalRT, (1000 / 1100 + 1) / 2);
});

test("interpolates percentiles on sorted values without mutating its input", () => {
  const values = [30, 10, 40, 20];
  assert.equal(percentile(values, 0.1), 13);
  assert.equal(percentile(values, 0.9), 37);
  assert.equal(percentile(values, 0), 10);
  assert.equal(percentile(values, 1), 40);
  assert.equal(percentile([40], 0.9), 40);
  assert.equal(percentile([], 0.9), null);
  assert.deepEqual(values, [30, 10, 40, 20]);
});

test("CSV fields preserve raw precision and leave nonexistent timing fields blank", () => {
  const attempts = [falseStart, response(100.00012), timeout];
  const [header, ...rows] = serializeCSV(attempts).trimEnd().split("\r\n");
  assert.deepEqual(header.split(","), CSV_HEADERS);

  const rtIndex = CSV_HEADERS.indexOf("RT_ms");
  const presentedIndex = CSV_HEADERS.indexOf("stimulus_presented");
  const classIndex = CSV_HEADERS.indexOf("response_class");
  const reconstructed = rows.map((row) => {
    const fields = row.split(",");
    assert.equal(fields.length, CSV_HEADERS.length);
    return {
      RT_ms: fields[rtIndex] === "" ? null : Number(fields[rtIndex]),
      stimulus_presented: fields[presentedIndex] === "1",
      response_class: fields[classIndex],
    };
  });

  assert.deepEqual(reconstructed, attempts);
  assert.deepEqual(calculateMetrics(reconstructed), calculateMetrics(attempts));
  assert.match(serializeCSV([{ session_id: 'session,"quoted"' }]), /\r\n"session,""quoted""",/);
});
