# Mandrake Vigilance Challenge

*A Multimodal Psychomotor Vigilance Game*

National Tsing Hua University · Human-Computer Interaction · Assignment 3, Task 2

Watch over a potted Mandrake in a magical greenhouse. When it suddenly emerges and screams, press **Space** as quickly as you can to cast a spell and send it back into the pot. The game adapts the Psychomotor Vigilance Task (PVT) into a three-minute, single-response audiovisual experiment.

> Inspired by the Mandrake from the Harry Potter universe. Developed as a non-commercial academic project for an HCI course.

The site uses HTML, CSS, and vanilla JavaScript and runs offline. The greenhouse and transparent prop sprites are bundled WebP illustrations in `assets/images/`. The waiting and emerged sprites share the same pot body and contact shadow, so the sudden change is concentrated on the creature.

`audio.js` prepares reusable Web Audio buffers before the first trial. The creature cry combines irregular vocal pulses, breath noise, and resonances that change as the cry builds. **Test Sound** previews the same cue used during the experiment. A short airy sweep and damped chimes accompany successful responses. All audio is generated locally.

## Run locally

Use a desktop or laptop with a physical keyboard, a current browser with Web Audio support, and working audio output. From the extracted project folder, run:

```sh
python3 -m http.server 3000 --bind 127.0.0.1
```

Open the site at [http://127.0.0.1:3000/](http://127.0.0.1:3000/). Keep `assets/` beside `index.html` when copying or zipping the project. A browser that permits local scripts, images, and Web Audio may also run `index.html` directly. Local HTTP is the verified launch method.

On the welcome screen, adjust the volume from 5% to 100% (default 55%), select **Test Sound**, and choose a comfortable level. Select **Start Experiment** when ready. The volume is fixed for the run. The welcome screen and sound preview are outside the experimental session.

## Experimental protocol

- The formal session runs for 180 seconds. The timer starts when the game enters its first waiting phase. A stimulus already on screen at 180 seconds may finish through a response or timeout and its feedback, so the results page can arrive shortly after three minutes.
- Each waiting phase independently samples `1000 + Math.random() * 2000` ms. A quiet Mandrake rests in the pot during the wait. One callback updates the Mandrake's visible state and triggers the scream. The scream grows in pitch and volume for about one second and then holds.
- Press the physical **Space** key once per stimulus. The game prevents page scrolling, ignores auto-repeat and inputs during feedback, and requires release before another press. A measured response ends the scream and starts the spell animation and RT feedback. The next wait follows a fixed 500 ms feedback interval.
- The experiment uses a single audiovisual condition. The elapsed display reports session time, and upcoming stimulus times are hidden.
- Leaving the tab or window, minimizing it, or refreshing interrupts an active run. Tracking and stimulus audio stop, the results are labeled **Session Interrupted**, and completed attempts remain available. A browser-delivered response timestamp from before the active stimulus can also interrupt a run to avoid treating queued input as an RT. Local browser storage retains the most recent session for refresh recovery. Recovery depends on the browser allowing storage.
- Download the data before selecting **Restart Experiment**. Confirming restart discards the current result from the browser and returns to the instructions.

### Reaction time and classifications

The onset callback uses `requestAnimationFrame` to coordinate the visible state change with the audio trigger. The program records onset and audio trigger timestamps on the `performance.now()` clock. A compatible keyboard event timestamp supplies the end time, with the handler timestamp as a fallback. `RT_ms = response_timestamp_ms − stimulus_onset_ms`. The RT ends before feedback starts.

| Class | Rule | Treatment |
| --- | --- | --- |
| False start | Space during the waiting phase | Cancels the wait, shows **Too Early**, and leaves RT blank |
| Anticipation | 0 ≤ RT < 100 ms | Records the measured RT and excludes it from reciprocal RT statistics |
| Normal response | 100 ≤ RT < 500 ms | Includes the measured RT in valid responses |
| Lapse | 500 ≤ RT < 10,000 ms | Includes the measured RT in both valid responses and error trials |
| Timeout | No accepted response before 10,000 ms | Shows **No Response** and leaves RT blank |

## HCI design

- **Perceptual salience (Lecture Topic 05, Universal Design & Evaluation).** The sudden appearance of the root character, its open mouth, strong visual contrast, and rising sound draw bottom-up attention. The background remains visually quiet during the wait.
- **Multimodal input and output (Lecture Topic 02, The Human).** A single keyboard action responds to both the visual cue and the sound. Sound supplements visual detection, and a consistent key keeps the task focused on reaction time without a pointing or choice requirement.
- **Emotion and human performance (Lecture Topic 04, Human/Machine Memory).** The greenhouse, Mandrake, and spell feedback aim to make repetition more engaging. The task still asks for one action to one stimulus. These lecture concepts motivate the design, and demonstrating an effect on vigilance would require separate evidence.

## Results and calculation

Each completed attempt has exactly one class. Total attempts sum all five classes. **Stimuli Presented** includes anticipations, normal responses, lapses, and timeouts. **Valid Response Trials** counts normal responses and lapses. **Error Trials** counts false starts, anticipations, lapses, and timeouts. A lapse contributes to both Valid Response Trials and Error Trials.

The seven PVT metrics follow Lecture Topic 06, User Research and Human-AI Performance, pp. 10–11. For each valid response, reciprocal RT is `1000 / RT_ms` in s⁻¹. Calculate the reciprocal for each reaction before averaging. Sort valid RTs in milliseconds to select the fastest and slowest groups, with `k = ceil(0.1 × Valid Response Trials)` for each group.

| Metric | Calculation |
| --- | --- |
| Mean Reciprocal RT (1/RT) | Mean of `1000 / RT_ms` across all valid responses |
| Mean Reciprocal RT Excluding Lapses (1/RT500) | Mean of `1000 / RT_ms` over responses with 100 ≤ RT < 500 ms |
| Reciprocal RT Variability | P90 minus P10 of the valid reciprocal RTs, using linear interpolation at zero-based rank `(n − 1) × p`, as in Excel `PERCENTILE.INC` |
| False RT (%) | `100 × (False Starts + Anticipations) / Stimuli Presented` |
| Lapses | Count of measured RTs ≥ 500 ms and the rate `100 × Lapse Count / Valid Response Trials` |
| Fastest 10% Reciprocal RT | Mean of `1000 / RT_ms` for the `k` smallest valid RTs |
| Slowest 10% Reciprocal RT | Mean of `1000 / RT_ms` for the `k` largest valid RTs |

Reciprocal values are displayed to three decimal places and percentages to two. Counts are integers, and undefined values display **N/A**. The trial chart plots measured RTs against attempt numbers and marks the 500 ms lapse threshold. Attempts without a measured RT have no plotted point.

### Export

- **Download Raw Data CSV** writes `mandrake_pvt_YYYY-MM-DD_HH-MM-SS.csv`, using the UTC session start in the filename. Each completed attempt includes the session ID, classification, planned and elapsed wait, cue and response timestamps, available RT, indicator columns, session status, and duration. Event times for calculating RT share a monotonic clock. The separate `timestamp` column holds a UTC wall-clock timestamp.
- **Download Metrics Summary** writes `mandrake_pvt_YYYY-MM-DD_HH-MM-SS_summary.json`. It includes the seven metrics, basic counts, elapsed and target duration, session status, and any interruption reason. It keeps session metadata available even when the CSV contains only headers because zero attempts completed.

## Tests and verification

Run the unit and game-logic tests with Node.js from the project folder:

```sh
node --test tests/*.test.js
```

Run the optional browser smoke test with Python, Playwright, and Chromium installed. It starts a temporary local HTTP server when `--url` is omitted.

```sh
python3 tests/browser-smoke.py --screenshots /tmp/mandrake-shots
```

| Check | Observed result |
| --- | --- |
| Node.js test suite | 22 passed, including assignment sample metrics, class boundaries, empty and single-element data, timers, and Web Audio scheduling |
| Chromium HTTP smoke test | Passed with the WebP artwork and buffered audio at 1440 × 810 and 390 × 844. The virtual clock exercised the 180-second protocol, all response classes, cry onset and stop, UI states, CSV/metric agreement, and restart. The test simulated the visibility event and also checked recovery after an actual refresh. |
| Real-time Chromium baseline | Before the audiovisual update, completed after 180.00 seconds of recorded session time, about 180.25 seconds on the external clock, with 65 automated responses |
| Zero-attempt interruption | Reload preserved interrupted status and metadata in the JSON, showed N/A where appropriate, and exported a header-only CSV |
| Web Audio preview | Digital output verified in Chromium |
| Direct `file://` launch | Skipped because the cloud Chromium administrator policy blocks local file navigation |

Browser timing measures when the application issues rendering and sound commands, and when the browser timestamps keyboard input. Screen refresh and rendering, audio buffering and output, and keyboard hardware add latency that this software cannot measure. Physical audiovisual synchronization and timing on other browsers or devices remain unverified. Actual tab switching and window minimization need checking on the participant's device. The narrow viewport check concerns layout, and the formal input remains a hardware keyboard. The game has no separate practice mode. Formal participant testing has not been conducted.

### Before a formal session

- [ ] Use the intended computer, physical keyboard, browser, screen, and audio output. Serve the unzipped folder over HTTP and check that the greenhouse, pot, Mandrake, and wand are visible.
- [ ] Use **Test Sound** and set a comfortable volume before starting. Confirm waiting is quiet and the sudden visual cue and scream are clear on the actual equipment.
- [ ] In a dry run, tap Space while waiting to confirm **Too Early**. Hold the key to check repeat suppression, then release it. Respond to a stimulus and check that the scream stops and the spell and RT appear.
- [ ] Leave one stimulus unanswered to verify **No Response** after 10 seconds. Run through three minutes and confirm **Session Complete**, seven metrics, and the 500 ms reference line.
- [ ] Download the CSV and JSON. Confirm that false starts and timeouts have blank RTs and that the metric counts match the attempt rows.
- [ ] After at least one response in a dry run, switch tabs, minimize, or refresh. Confirm **Session Interrupted** and check that completed rows can still be downloaded. Start separate dry runs to verify each interruption on the participant's browser.
- [ ] Discard the dry-run results through **Restart Experiment** and keep the page in the foreground for the participant's separate formal session.
