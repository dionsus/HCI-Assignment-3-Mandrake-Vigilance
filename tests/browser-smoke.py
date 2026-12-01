"""Exercise the offline game with headless Chromium and Playwright.

Run with: python3 tests/browser-smoke.py [--screenshots /tmp/mandrake-shots]
The browser clock is virtual for the full 180-second protocol. Web Audio
instrumentation checks scheduled node calls, without measuring speaker output.
"""

import argparse
import csv
from datetime import datetime, timedelta, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import math
from pathlib import Path
import re
import shutil
from statistics import mean
from threading import Thread
import time

from playwright.sync_api import Error, expect, sync_playwright


PROJECT_ROOT = Path(__file__).resolve().parents[1]
SESSION_DURATION_MS = 180_000
REQUIRED_CSV_FIELDS = (
    "session_id", "trial_number", "trial_type", "planned_isi_ms", "waiting_elapsed_ms",
    "stimulus_presented", "stimulus_onset_ms", "audio_trigger_ms", "response_timestamp_ms",
    "RT_ms", "response_class", "false_start", "anticipation", "lapse", "timeout",
    "valid_rt", "session_elapsed_ms", "timestamp",
)

# Keep intervals predictable for the test while still exercising the game's ISI formula.
PROBE = """
Math.random = () => 0.5;
window.audioCalls = [];
let screamBuffer;
for (const method of ['start', 'stop']) {
  const prototype = AudioBufferSourceNode.prototype;
  const original = prototype[method];
  prototype[method] = function (...args) {
    const result = original.apply(this, args);
    const state = document.body.dataset.state;
    if (!screamBuffer && method === 'start' && state === 'WELCOME') {
      screamBuffer = this.buffer;
    }
    if (screamBuffer && this.buffer === screamBuffer) {
      window.audioCalls.push({method, clock: performance.now(), state});
    }
    return result;
  };
}
"""


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def assert_state(page, state):
    expect(page.locator("body")).to_have_attribute("data-state", state)


def assert_layout(page, *selectors):
    info = page.evaluate(
        """selectors => ({
            viewport: document.documentElement.clientWidth,
            scrollWidth: document.documentElement.scrollWidth,
            boxes: selectors.map(selector => {
              const box = document.querySelector(selector).getBoundingClientRect();
              return {selector, left: box.left, right: box.right, width: box.width, height: box.height};
            }),
        })""",
        selectors,
    )
    assert info["scrollWidth"] <= info["viewport"], info
    for box in info["boxes"]:
        assert box["width"] > 0 and box["height"] > 0, box
        assert box["left"] >= -1 and box["right"] <= info["viewport"] + 1, box


def is_visible(page, selector):
    return page.locator(selector).evaluate(
        """image => {
          const style = getComputedStyle(image);
          return image.complete && image.naturalWidth > 0 && image.getClientRects().length > 0
            && style.visibility !== 'hidden' && Number(style.opacity) > 0;
        }"""
    )


def save_shot(page, directory, label):
    if directory:
        page.screenshot(path=directory / f"{label}.png", full_page=True)


def audio_calls(page, method):
    return page.evaluate("method => audioCalls.filter(call => call.method === method)", method)


def wait_for_audio_start(page):
    # Web Audio unlocks on a real user gesture even while the test clock is paused.
    deadline = time.monotonic() + 2
    while time.monotonic() < deadline:
        if len(audio_calls(page, "start")) == 1:
            return
        time.sleep(0.02)
    raise AssertionError("The test sound did not start the scream buffer")


def download_file(page, selector, suffix):
    with page.expect_download() as download_info:
        page.locator(selector).click()
    download = download_info.value
    assert re.fullmatch(r"mandrake_pvt_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}" + re.escape(suffix),
                        download.suggested_filename), download.suggested_filename
    return download.path()


def download_rows(page):
    path = download_file(page, "#download-csv", ".csv")
    with path.open(newline="", encoding="utf-8-sig") as file:
        reader = csv.DictReader(file)
        assert tuple(reader.fieldnames[:len(REQUIRED_CSV_FIELDS)]) == REQUIRED_CSV_FIELDS
        return list(reader)


def assert_summary_export(page, rows):
    path = download_file(page, "#download-summary", "_summary.json")
    summary = json.loads(path.read_text(encoding="utf-8"))
    assert summary["session_id"] == rows[0]["session_id"]
    assert summary["session_status"] == rows[0]["session_status"]
    assert summary["session_duration_ms"] == float(rows[0]["session_duration_ms"])
    assert summary["target_duration_ms"] == SESSION_DURATION_MS
    assert summary["metrics"]["totalAttempts"] == len(rows)


def percentile(values, fraction):
    points = sorted(values)
    rank = (len(points) - 1) * fraction
    unrounded_rank = rank - math.floor(rank)
    return points[math.floor(rank)] * (1 - unrounded_rank) + points[math.ceil(rank)] * unrounded_rank


def assert_metric_text(page, selector, value, places):
    text = page.locator(selector).inner_text().strip()
    match = re.fullmatch(rf"(\d+\.\d{{{places}}})\s*(?:s⁻¹|%)", text)
    assert match, (selector, text)
    # A value halfway between two display values rounds differently in Python
    # and JavaScript, so compare to the precision of the formatted reading.
    tolerance = 0.500001 * 10 ** -places
    assert math.isclose(float(match[1]), value, abs_tol=tolerance), (selector, text, value)


def assert_export(page, rows):
    expected = ["false_start", "anticipation", "normal", "lapse", "timeout"]
    assert [row["response_class"] for row in rows[:5]] == expected
    assert len({row["session_id"] for row in rows}) == 1
    assert {row["session_status"] for row in rows} == {"complete"}
    duration = {float(row["session_duration_ms"]) for row in rows}
    assert len(duration) == 1 and 180_000 <= duration.pop() <= 190_500

    for attempt_number, row in enumerate(rows, start=1):
        assert int(row["trial_number"]) == attempt_number
        assert 1_000 <= float(row["planned_isi_ms"]) <= 3_000
        assert row["timestamp"]
        expected_class = row["response_class"]
        assert row["stimulus_presented"] == ("0" if expected_class == "false_start" else "1")
        assert row["valid_rt"] == ("1" if expected_class in {"normal", "lapse"} else "0")
        if expected_class in {"false_start", "timeout"}:
            assert row["RT_ms"] == ""
        else:
            elapsed = float(row["response_timestamp_ms"]) - float(row["stimulus_onset_ms"])
            assert math.isclose(float(row["RT_ms"]), elapsed, abs_tol=1e-6)
        if expected_class == "false_start":
            assert row["stimulus_onset_ms"] == row["audio_trigger_ms"] == ""
        else:
            onset = float(row["stimulus_onset_ms"])
            assert 0 <= float(row["audio_trigger_ms"]) - onset < 17
            assert math.isclose(float(row["planned_isi_ms"]), float(row["waiting_elapsed_ms"]), abs_tol=17)
        if expected_class == "timeout":
            assert row["response_timestamp_ms"] == ""

    reaction_times = sorted(float(row["RT_ms"]) for row in rows if row["valid_rt"] == "1")
    reciprocal = [1000 / rt for rt in reaction_times]
    tail_count = math.ceil(len(reciprocal) / 10)
    presented = sum(row["stimulus_presented"] == "1" for row in rows)
    false_responses = sum(row["response_class"] in {"false_start", "anticipation"} for row in rows)
    lapses = sum(row["response_class"] == "lapse" for row in rows)
    assert_metric_text(page, "#metric-mean", mean(reciprocal), 3)
    assert_metric_text(page, "#metric-no-lapses", mean(1000 / rt for rt in reaction_times if rt < 500), 3)
    assert_metric_text(page, "#metric-variability", percentile(reciprocal, 0.9) - percentile(reciprocal, 0.1), 3)
    assert_metric_text(page, "#metric-false", 100 * false_responses / presented, 2)
    expect(page.locator("#metric-lapses")).to_have_text(f"{lapses} ({100 * lapses / len(reciprocal):.2f}%)")
    assert_metric_text(page, "#metric-fastest", mean(reciprocal[:tail_count]), 3)
    assert_metric_text(page, "#metric-slowest", mean(reciprocal[-tail_count:]), 3)
    expect(page.locator("#chart").get_by_text("Lapse threshold", exact=False)).to_be_visible()
    expect(page.locator("#chart .point")).to_have_count(sum(bool(row["RT_ms"]) for row in rows))


def open_protocol_page(browser, url, viewport):
    page = browser.new_page(viewport=viewport, accept_downloads=True)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("response", lambda response: errors.append(
        f"HTTP {response.status}: {response.url}") if response.status >= 400 else None)
    page.on("requestfailed", lambda request: errors.append(
        f"{request.failure}: {request.url}"))
    page.add_init_script(PROBE)
    anchor = datetime(2026, 1, 1, tzinfo=timezone.utc)
    page.clock.install(time=anchor)
    page.clock.pause_at(anchor + timedelta(seconds=1))
    page.goto(url, wait_until="load")
    assert_state(page, "WELCOME")
    return page, errors


def open_stimulus(page, offset=20):
    page.clock.run_for(2_000 + offset)
    assert_state(page, "STIMULUS_ACTIVE")


def check_main_flow(browser, url, screenshots):
    page, errors = open_protocol_page(browser, url, {"width": 1440, "height": 810})
    expect(page.get_by_role("heading", name="Mandrake Vigilance Challenge")).to_be_visible()
    expect(page.get_by_text("A Multimodal Psychomotor Vigilance Game")).to_be_visible()
    assert_layout(page, "#stage", "#welcome", "#start-button", "#test-sound", "#volume")
    stage = page.locator("#stage").bounding_box()
    briefing = page.locator("#welcome").bounding_box()
    assert stage["x"] + stage["width"] < briefing["x"], (stage, briefing)
    assert is_visible(page, "#mandrake-waiting") and not is_visible(page, "#mandrake-stimulus")
    save_shot(page, screenshots, "01-welcome")

    page.locator("#volume").focus()
    page.keyboard.press("ArrowRight")
    expect(page.locator("#volume-value")).to_have_text("56%")
    page.locator("#test-sound").click()
    wait_for_audio_start(page)
    page.evaluate("audioCalls.length = 0")

    started = page.evaluate("performance.now()")
    page.locator("#start-button").click()
    assert_state(page, "WAITING")
    expect(page.locator("#game-hud")).to_be_visible()
    expect(page.locator("#volume")).to_be_hidden()
    assert_layout(page, "#stage", "#game-hud")
    save_shot(page, screenshots, "02-waiting")
    page.clock.run_for(400)
    assert audio_calls(page, "start") == []
    scrolled_before = page.evaluate("scrollY")
    page.keyboard.down("Space")
    assert_state(page, "FALSE_START_FEEDBACK")
    expect(page.locator("#feedback")).to_contain_text(re.compile("Too Early", re.I))
    expect(page.locator("#false-starts")).to_have_text("1")
    assert page.evaluate("scrollY") == scrolled_before
    page.keyboard.down("Space")
    page.clock.run_for(500 + 1_980)
    assert_state(page, "WAITING")
    assert audio_calls(page, "start") == []
    page.clock.run_for(40)
    assert_state(page, "STIMULUS_ACTIVE")
    assert is_visible(page, "#mandrake-stimulus") and not is_visible(page, "#mandrake-waiting")
    starts = audio_calls(page, "start")
    assert len(starts) == 1 and starts[0]["state"] == "STIMULUS_ACTIVE", starts
    save_shot(page, screenshots, "03-stimulus")
    page.keyboard.down("Space")
    assert_state(page, "STIMULUS_ACTIVE")
    page.keyboard.up("Space")
    stops = len(audio_calls(page, "stop"))
    page.keyboard.press("Space")
    assert_state(page, "RESPONSE_FEEDBACK")
    assert len(audio_calls(page, "stop")) == stops + 1
    expect(page.locator("#feedback")).to_contain_text("ms")
    expect(page.locator("#stage")).to_have_class(re.compile("is-casting"))
    save_shot(page, screenshots, "04-response")
    expect(page.locator("#attempt-count")).to_have_text("2")

    page.clock.run_for(500)
    open_stimulus(page, offset=250)
    page.keyboard.press("Space")
    assert_state(page, "RESPONSE_FEEDBACK")
    page.clock.run_for(500)
    open_stimulus(page, offset=650)
    page.keyboard.press("Space")
    assert_state(page, "RESPONSE_FEEDBACK")

    page.clock.run_for(500)
    open_stimulus(page)
    page.clock.run_for(10_000)
    assert_state(page, "RESPONSE_FEEDBACK")
    expect(page.locator("#attempt-count")).to_have_text("5")

    elapsed = page.evaluate("performance.now()") - started
    page.clock.run_for(SESSION_DURATION_MS - elapsed - 1)
    expect(page.locator("#results")).to_be_hidden()
    page.clock.run_for(10_600)
    assert_state(page, "FINISHED")
    expect(page.locator("#result-title")).to_have_text("Session Complete")
    assert_layout(page, "#results", "#download-csv", "#chart")
    save_shot(page, screenshots, "05-results")
    rows = download_rows(page)
    assert_export(page, rows)
    assert_summary_export(page, rows)

    page.once("dialog", lambda dialog: dialog.dismiss())
    page.locator("#restart-button").click()
    assert_state(page, "FINISHED")
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator("#restart-button").click()
    assert_state(page, "WELCOME")
    expect(page.locator("#results")).to_be_hidden()
    page.locator("#start-button").click()
    assert_state(page, "WAITING")
    expect(page.locator("#attempt-count")).to_have_text("0")
    starts = len(audio_calls(page, "start"))
    page.clock.run_for(1_980)
    assert len(audio_calls(page, "start")) == starts
    page.clock.run_for(40)
    assert len(audio_calls(page, "start")) == starts + 1

    stops = len(audio_calls(page, "stop"))
    page.evaluate("""() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }""")
    assert_state(page, "FINISHED")
    expect(page.locator("#result-title")).to_have_text("Session Interrupted")
    assert len(audio_calls(page, "stop")) == stops + 1
    starts = len(audio_calls(page, "start"))
    page.clock.run_for(15_000)
    assert_state(page, "FINISHED")
    assert len(audio_calls(page, "start")) == starts
    assert not errors, errors
    page.close()
    print("PASS Desktop protocol, audio scheduling, raw export, restart and visibility interruption")


def check_reload_and_mobile(browser, url, screenshots):
    page, errors = open_protocol_page(browser, url, {"width": 390, "height": 844})
    assert_layout(page, "#stage", "#welcome", "#start-button")
    save_shot(page, screenshots, "06-mobile-welcome")
    page.locator("#start-button").click()
    assert_state(page, "WAITING")
    assert_layout(page, "#stage", "#game-hud")
    open_stimulus(page, offset=260)
    page.keyboard.press("Space")
    assert_state(page, "RESPONSE_FEEDBACK")
    page.clock.run_for(500)
    open_stimulus(page)
    page.reload(wait_until="load")
    assert_state(page, "FINISHED")
    expect(page.locator("#result-title")).to_have_text("Session Interrupted")
    assert_layout(page, "#results", "#download-csv", "#chart")
    save_shot(page, screenshots, "07-mobile-interrupted")
    rows = download_rows(page)
    assert len(rows) == 1
    assert rows[0]["session_status"] == "interrupted" and rows[0]["response_class"] == "normal"
    assert_summary_export(page, rows)
    assert not errors, errors
    page.close()
    print("PASS Narrow viewport, refresh interruption and completed-row recovery")


def check_file_url(browser):
    try:
        page, errors = open_protocol_page(browser, (PROJECT_ROOT / "index.html").as_uri(),
                                          {"width": 1280, "height": 720})
    except Error as error:
        if "net::ERR_BLOCKED_BY_ADMINISTRATOR" not in str(error):
            raise
        print("SKIP Direct file:// launch is blocked by the Chromium administrator policy")
        return
    page.locator("#start-button").click()
    assert_state(page, "WAITING")
    open_stimulus(page, offset=250)
    page.keyboard.press("Space")
    assert_state(page, "RESPONSE_FEEDBACK")
    assert not errors, errors
    page.close()
    print("PASS Direct file:// launch")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", help="Use an already running local HTTP server")
    parser.add_argument("--screenshots", type=Path, help="Write screenshots to this directory")
    parser.add_argument("--chromium", help="Chromium executable; defaults to chromium or Chrome")
    options = parser.parse_args()
    if options.screenshots:
        options.screenshots.mkdir(parents=True, exist_ok=True)

    server = None
    url = options.url
    if not url:
        server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=PROJECT_ROOT))
        Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/"

    executable = options.chromium or shutil.which("chromium") or shutil.which("google-chrome")
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=executable)
            check_main_flow(browser, url, options.screenshots)
            check_reload_and_mobile(browser, url, options.screenshots)
            check_file_url(browser)
            browser.close()
    finally:
        if server:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    main()
