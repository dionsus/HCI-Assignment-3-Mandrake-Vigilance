(function (root, factory) {
  const audio = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = audio;
  } else {
    root.MandrakeAudio = audio;
  }
})(globalThis, function () {
  'use strict';

  const SAMPLE_RATE = 48_000;
  const TAU = 2 * Math.PI;
  const DEFAULT_VOLUME = 0.55;
  const SCREAM_DURATION = 10.2;
  const PREVIEW_DURATION = 1.35;
  const STOP_FADE = 0.005;

  function seededNoise(seed) {
    return () => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / 2 ** 31 - 1;
    };
  }

  // Damped resonances model the throat, mouth and nasal cavity. Bandwidth
  // controls how broadly each cavity colors the incoming air pulses.
  function formant(frequency, bandwidth) {
    const decay = Math.exp(-Math.PI * bandwidth / SAMPLE_RATE);
    const decaySquared = decay * decay;
    let pole;
    let inputGain;
    let last = 0;
    let previous = 0;

    function tune(hz) {
      const angle = TAU * hz / SAMPLE_RATE;
      pole = 2 * decay * Math.cos(angle);
      inputGain = 2 * (1 - decay) * Math.sin(angle);
    }

    function filter(input) {
      const sample = inputGain * input + pole * last - decaySquared * previous;
      previous = last;
      last = sample;
      return sample;
    }

    tune(frequency);
    return { tune, filter };
  }

  function createScream(context) {
    const buffer = context.createBuffer(1, Math.round(SAMPLE_RATE * SCREAM_DURATION), SAMPLE_RATE);
    const samples = buffer.getChannelData(0);
    const noise = seededNoise(0x1a7d4e2);
    const throat = formant(620, 210);
    const mouth = formant(1550, 330);
    const nose = formant(2630, 510);
    let phase = 0;
    let airflow = 0;
    let flutter = 0;
    let pulseScale = 1;
    let previousNoise = 0;
    let peak = 0;

    // The pre-roll settles the virtual throat before the audible onset. Each
    // trial then starts with the same fully formed, already audible sound.
    for (let i = -2400; i < samples.length; i += 1) {
      const time = Math.max(0, i / SAMPLE_RATE);
      const rise = Math.min(1, time);
      const opening = 1 - Math.exp(-time * 12);
      const pitch = 352 + 145 * rise + 24 * Math.sin(TAU * 5.3 * time)
        + 13 * Math.sin(TAU * 2.4 * time + 1.1) + flutter;
      phase += pitch / SAMPLE_RATE;
      if (phase >= 1) {
        phase -= 1;
        flutter = 16 * noise();
        pulseScale = 1 + 0.24 * noise();
      }

      // A glottal pulse closes more quickly than it opens. Its derivative
      // supplies the harmonics, while irregular breaths roughen the cry.
      const openTime = 0.40 + 0.055 * Math.sin(TAU * 3.6 * time);
      const closeTime = openTime + 0.16;
      let nextAirflow = 0;
      if (phase < openTime) {
        nextAirflow = 0.5 - 0.5 * Math.cos(Math.PI * phase / openTime);
      } else if (phase < closeTime) {
        nextAirflow = Math.cos(Math.PI * 0.5 * (phase - openTime) / (closeTime - openTime));
      }
      nextAirflow *= pulseScale;
      const breathing = noise();
      const rasp = (breathing - previousNoise) * (0.08 + 0.09 * nextAirflow);
      const excitation = 9 * (nextAirflow - airflow) + rasp;
      airflow = nextAirflow;
      previousNoise = breathing;

      if (i % 48 === 0) {
        const vowelDrift = Math.sin(TAU * 1.5 * time);
        throat.tune(620 + 310 * opening + 70 * vowelDrift);
        mouth.tune(1550 + 200 * opening - 85 * vowelDrift);
        nose.tune(2630 + 110 * vowelDrift);
      }
      const voice = 0.75 * throat.filter(excitation) + 0.45 * mouth.filter(excitation)
        + 0.23 * nose.filter(excitation) + 0.045 * excitation;
      if (i < 0) continue;

      const effort = 0.52 + 0.48 * rise;
      const tremor = 0.89 + 0.11 * Math.sin(TAU * 6.8 * time + 0.4);
      const edge = Math.min(1, (i + 1) / 8, (samples.length - i) / 240);
      const sample = voice * effort * tremor * edge;
      samples[i] = sample;
      peak = Math.max(peak, Math.abs(sample));
    }

    // A single peak cap preserves the onset and rising envelope relative to
    // one another while leaving headroom before the participant's volume gain.
    const scale = 0.48 / peak;
    for (let i = 0; i < samples.length; i += 1) samples[i] *= scale;
    return buffer;
  }

  function createCast(context) {
    const buffer = context.createBuffer(1, Math.round(SAMPLE_RATE * 0.39), SAMPLE_RATE);
    const samples = buffer.getChannelData(0);
    const noise = seededNoise(0x404d5f9);
    const air = formant(1150, 920);
    const chimes = [
      { onset: 0.015, pitch: 659.25, level: 0.085 },
      { onset: 0.042, pitch: 987.77, level: 0.073 },
      { onset: 0.087, pitch: 1318.51, level: 0.047 },
    ];
    let previousNoise = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const time = i / SAMPLE_RATE;
      const breath = noise();
      air.tune(900 + 5600 * time);
      const sweep = air.filter(breath - previousNoise) * Math.sin(Math.PI * Math.min(1, time / 0.14));
      previousNoise = breath;
      let sample = 0.19 * sweep;
      for (const { onset, pitch, level } of chimes) {
        const age = time - onset;
        if (age < 0) continue;
        const phase = TAU * pitch * age;
        const strike = Math.min(1, age / 0.004);
        sample += level * strike * (Math.sin(phase) * Math.exp(-15 * age)
          + 0.31 * Math.sin(2.075 * phase) * Math.exp(-24 * age)
          + 0.13 * Math.sin(3.41 * phase) * Math.exp(-36 * age));
      }
      samples[i] = sample * Math.min(1, (samples.length - i) / 360);
    }
    return buffer;
  }

  function createEarly(context) {
    const buffer = context.createBuffer(1, Math.round(SAMPLE_RATE * 0.14), SAMPLE_RATE);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i += 1) {
      const time = i / SAMPLE_RATE;
      const phase = TAU * (285 * time - 240 * time * time);
      const envelope = Math.sin(Math.PI * i / samples.length);
      samples[i] = 0.065 * Math.sin(phase) * envelope;
    }
    return buffer;
  }

  function createAudio({ AudioContextClass = globalThis.AudioContext ?? globalThis.webkitAudioContext } = {}) {
    let context;
    let master;
    let cues;
    let playingCue;
    let volume = DEFAULT_VOLUME;

    async function enable() {
      if (!AudioContextClass) throw new Error('This browser does not support Web Audio.');

      if (!context || context.state === 'closed') {
        context = new AudioContextClass();
        master = context.createGain();
        master.gain.value = volume;
        master.connect(context.destination);
      }

      if (context.state !== 'running') await context.resume();
      if (context.state !== 'running') throw new Error('Audio could not start.');
      cues ??= { scream: createScream(context), cast: createCast(context), early: createEarly(context) };
    }

    function setVolume(value) {
      if (!Number.isFinite(value)) return;
      volume = Math.max(0, Math.min(1, value));
      if (master) master.gain.value = volume;
    }

    function stop() {
      if (!playingCue) return;
      const { source, output } = playingCue;
      playingCue = null;
      const time = context.currentTime;
      const gain = output.gain;

      if (context.state !== 'running') {
        // Disconnect immediately if the audio clock is suspended.
        output.disconnect();
        source.stop(time);
        return;
      }

      if (typeof gain.cancelAndHoldAtTime === 'function') {
        gain.cancelAndHoldAtTime(time);
        gain.linearRampToValueAtTime(0, time + STOP_FADE);
      } else {
        gain.cancelScheduledValues(time);
        gain.setTargetAtTime(0, time, 0.001);
      }
      source.stop(time + STOP_FADE);
    }

    function playCue(buffer, duration) {
      if (!buffer || context?.state !== 'running') return false;
      stop();

      const time = context.currentTime;
      const output = context.createGain();
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(output);
      output.connect(master);

      const cue = { source, output };
      playingCue = cue;
      source.onended = () => {
        if (playingCue === cue) playingCue = null;
        source.disconnect();
        output.disconnect();
      };
      source.start(time);
      if (duration !== undefined) {
        output.gain.setValueAtTime(1, time + duration - STOP_FADE);
        output.gain.linearRampToValueAtTime(0, time + duration);
        source.stop(time + duration);
      }
      return true;
    }

    async function testSound() {
      await enable();
      playCue(cues.scream, PREVIEW_DURATION);
    }

    return {
      enable,
      setVolume,
      testSound,
      startScream: () => playCue(cues?.scream),
      stop,
      playCast: () => playCue(cues?.cast),
      playEarly: () => playCue(cues?.early),
    };
  }

  return { createAudio };
});
