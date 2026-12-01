const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createAudio } = require('../audio.js');

function mockParam() {
  const events = [];
  return {
    value: 1,
    events,
    setValueAtTime: (...args) => events.push(['set', ...args]),
    linearRampToValueAtTime: (...args) => events.push(['ramp', ...args]),
    cancelAndHoldAtTime: (...args) => events.push(['hold', ...args]),
  };
}

function mockNode(properties) {
  return {
    ...properties,
    connectedTo: null,
    connect(destination) { this.connectedTo = destination; },
    disconnect() { this.connectedTo = null; },
  };
}

function setup() {
  const harness = {};
  harness.audio = createAudio({
    AudioContextClass: class {
      state = 'suspended';
      currentTime = 12;
      destination = {};
      oscillators = [];
      gains = [];

      constructor() { harness.context = this; }

      resume() { this.state = 'running'; }

      createGain() {
        const node = mockNode({ gain: mockParam() });
        this.gains.push(node);
        return node;
      }

      createBiquadFilter() {
        return mockNode({ frequency: mockParam(), Q: mockParam() });
      }

      createOscillator() {
        const node = mockNode({
          frequency: mockParam(),
          start(time) { this.startedAt = time; },
          stop(time) { this.stopsAt = time; },
        });
        this.oscillators.push(node);
        return node;
      }
    },
  });
  return harness;
}

test('only starts Web Audio after a user action and restores the chosen volume', async () => {
  const harness = setup();
  harness.audio.setVolume(0.38);
  assert.equal(harness.audio.startScream(), false);
  assert.equal(harness.context, undefined);

  await harness.audio.enable();
  assert.equal(harness.context.state, 'running');
  assert.equal(harness.context.gains[0].gain.value, 0.38);
  assert.deepEqual(harness.context.oscillators, []);

  harness.audio.setVolume(2);
  assert.equal(harness.context.gains[0].gain.value, 1);
});

test('uses the same immediately audible onset and one-second ramps for preview and stimulus', async () => {
  const harness = setup();
  await harness.audio.testSound();
  const { context } = harness;
  const preview = context.oscillators.slice();
  const previewGain = context.gains[1].gain.events.slice(0, 2);
  assert.equal(preview.length, 2);
  assert.equal(preview[0].startedAt, 12);
  assert.equal(preview[0].stopsAt, 13.35);
  assert.ok(previewGain[0][1] > 0);
  assert.ok(previewGain[1][1] > previewGain[0][1]);
  assert.equal(previewGain[1][2] - previewGain[0][2], 1);

  context.currentTime = 12.5;
  assert.equal(harness.audio.startScream(), true);
  const stimulus = context.oscillators.slice(2);
  assert.equal(preview[0].stopsAt, 12.505);
  assert.equal(stimulus[0].startedAt, 12.5);
  assert.equal(stimulus[0].stopsAt, undefined);
  assert.deepEqual(context.gains[2].gain.events, previewGain.map(([op, value, time]) => [op, value, time + 0.5]));
  for (const [index, oscillator] of stimulus.entries()) {
    assert.deepEqual(oscillator.frequency.events, preview[index].frequency.events.map(([op, value, time]) => [op, value, time + 0.5]));
  }
});

test('stops the scream on response, and limits feedback sound to its brief cue', async () => {
  const harness = setup();
  await harness.audio.enable();
  harness.audio.startScream();
  const { context } = harness;
  context.currentTime = 12.25;
  harness.audio.stop();
  assert.deepEqual(context.gains[1].gain.events.slice(-2), [['hold', 12.25], ['ramp', 0, 12.255]]);
  assert.equal(context.oscillators[0].stopsAt, 12.255);
  assert.equal(context.oscillators[1].stopsAt, 12.255);
  harness.audio.playCast();
  assert.equal(context.oscillators.length, 4);
  assert.equal(context.oscillators[2].stopsAt, 12.45);
  context.oscillators[0].onended();
  context.oscillators[1].onended();
  assert.equal(context.gains[1].connectedTo, null);
  assert.equal(context.gains[2].connectedTo, context.gains[0]);
});

test('disconnects a suspended cue so an interrupted session cannot resume its audio', async () => {
  const harness = setup();
  await harness.audio.enable();
  harness.audio.startScream();
  harness.context.state = 'suspended';
  harness.audio.stop();
  assert.equal(harness.context.gains[1].connectedTo, null);
  assert.equal(harness.audio.startScream(), false);
});
