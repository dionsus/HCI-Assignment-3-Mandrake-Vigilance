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
      sources = [];
      gains = [];

      constructor() { harness.context = this; }

      resume() { this.state = 'running'; }

      createBuffer(channels, frames, sampleRate) {
        assert.equal(channels, 1);
        const signal = new Float32Array(frames);
        return { sampleRate, duration: frames / sampleRate, getChannelData: () => signal };
      }

      createGain() {
        const node = mockNode({ gain: mockParam() });
        this.gains.push(node);
        return node;
      }

      createBufferSource() {
        const node = mockNode({
          start(time) { this.startedAt = time; },
          stop(time) { this.stopsAt = time; },
        });
        this.sources.push(node);
        return node;
      }
    },
  });
  return harness;
}

function rms(buffer, from, to) {
  const signal = buffer.getChannelData(0).subarray(from * buffer.sampleRate, to * buffer.sampleRate);
  return Math.sqrt(signal.reduce((sum, sample) => sum + sample * sample, 0) / signal.length);
}

test('only initializes Web Audio after enable and uses the chosen volume', async () => {
  const harness = setup();
  harness.audio.setVolume(0.38);
  assert.equal(harness.audio.startScream(), false);
  assert.equal(harness.context, undefined);

  await harness.audio.enable();
  assert.equal(harness.context.state, 'running');
  assert.equal(harness.context.gains[0].gain.value, 0.38);
  assert.deepEqual(harness.context.sources, []);

  harness.audio.setVolume(2);
  assert.equal(harness.context.gains[0].gain.value, 1);
});

test('reuses the same bounded, immediately audible and increasing cry for preview and stimulus', async () => {
  const harness = setup();
  await harness.audio.testSound();
  const { context } = harness;
  const [preview] = context.sources;
  assert.equal(preview.startedAt, 12);
  assert.equal(preview.stopsAt, 13.35);

  const scream = preview.buffer;
  assert.ok(scream.duration > 10);
  assert.ok(scream.getChannelData(0).every((sample) => Math.abs(sample) <= 0.481));
  const initialLevel = rms(scream, 0, 0.025);
  const raisedLevel = rms(scream, 0.9, 1);
  const sustainedLevel = rms(scream, 8, 9);
  assert.ok(initialLevel > 0.04, 'initial audio does not start with a silent fade-in');
  assert.ok(raisedLevel > 1.4 * initialLevel, 'the cry grows during the first second');
  assert.ok(sustainedLevel < 1.2 * raisedLevel, 'the cry levels off');

  context.currentTime = 12.5;
  assert.equal(harness.audio.startScream(), true);
  const [, stimulus] = context.sources;
  assert.equal(preview.stopsAt, 12.505);
  assert.equal(stimulus.buffer, scream);
  assert.equal(stimulus.startedAt, 12.5);
  assert.equal(stimulus.stopsAt, undefined);
});

test('stops the scream on response and uses a distinct, brief spell cue', async () => {
  const harness = setup();
  await harness.audio.enable();
  harness.audio.startScream();
  const { context } = harness;
  context.currentTime = 12.25;
  harness.audio.stop();
  assert.deepEqual(context.gains[1].gain.events.slice(-2), [['hold', 12.25], ['ramp', 0, 12.255]]);
  assert.equal(context.sources[0].stopsAt, 12.255);
  assert.ok(harness.audio.playCast());
  const [scream, spell] = context.sources;
  assert.notEqual(spell.buffer, scream.buffer);
  assert.equal(spell.buffer.duration, 0.39);
  assert.ok(rms(spell.buffer, 0, 0.15) > 0.015);
  scream.onended();
  assert.equal(scream.connectedTo, null);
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
