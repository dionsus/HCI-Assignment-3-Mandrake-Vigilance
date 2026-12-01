(function (root, factory) {
  const audio = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = audio;
  } else {
    root.MandrakeAudio = audio;
  }
})(globalThis, function () {
  'use strict';

  const DEFAULT_VOLUME = 0.55;
  const PREVIEW_DURATION = 1.35;
  const STOP_FADE = 0.005;

  function createAudio({ AudioContextClass = globalThis.AudioContext ?? globalThis.webkitAudioContext } = {}) {
    let context;
    let master;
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
    }

    function setVolume(value) {
      if (!Number.isFinite(value)) return;
      volume = Math.max(0, Math.min(1, value));
      if (master) master.gain.value = volume;
    }

    function stop() {
      if (!playingCue) return;
      const { output, oscillators } = playingCue;
      playingCue = null;
      const time = context.currentTime;
      const gain = output.gain;

      if (context.state !== 'running') {
        // Disconnect immediately if the audio clock is suspended.
        output.disconnect();
        for (const oscillator of oscillators) oscillator.stop(time);
        return;
      }

      if (typeof gain.cancelAndHoldAtTime === 'function') {
        gain.cancelAndHoldAtTime(time);
        gain.linearRampToValueAtTime(0, time + STOP_FADE);
      } else {
        gain.cancelScheduledValues(time);
        gain.setTargetAtTime(0, time, 0.001);
      }
      for (const oscillator of oscillators) oscillator.stop(time + STOP_FADE);
    }

    function playCue(buildSound, duration) {
      if (context?.state !== 'running') return false;
      stop();

      const time = context.currentTime;
      const output = context.createGain();
      const oscillators = [];
      const nodes = [output];

      function createTone(type, frequency, endFrequency, rampTime, destination) {
        const oscillator = context.createOscillator();
        oscillator.type = type;
        oscillator.frequency.setValueAtTime(frequency, time);
        oscillator.frequency.linearRampToValueAtTime(endFrequency, time + rampTime);
        oscillator.connect(destination);
        oscillators.push(oscillator);
        nodes.push(oscillator);
      }

      buildSound({ context, time, output, nodes, createTone });
      output.connect(master);
      const cue = { output, oscillators };
      playingCue = cue;
      let remaining = oscillators.length;

      for (const oscillator of oscillators) {
        oscillator.onended = () => {
          remaining -= 1;
          if (remaining === 0) {
            if (playingCue === cue) playingCue = null;
            for (const node of nodes) node.disconnect();
          }
        };
        oscillator.start(time);
        if (duration !== undefined) oscillator.stop(time + duration);
      }
      return true;
    }

    function playScream(duration) {
      return playCue(({ context, time, output, nodes, createTone }) => {
        const formant = context.createBiquadFilter();
        formant.type = 'bandpass';
        formant.frequency.setValueAtTime(840, time);
        formant.frequency.linearRampToValueAtTime(1150, time + 1);
        formant.Q.value = 0.85;
        formant.connect(output);
        nodes.push(formant);

        createTone('sawtooth', 270, 380, 1, formant);
        createTone('triangle', 289, 407, 1, formant);
        output.gain.setValueAtTime(0.13, time);
        output.gain.linearRampToValueAtTime(0.24, time + 1);
        if (duration !== undefined) {
          output.gain.setValueAtTime(0.24, time + duration - STOP_FADE);
          output.gain.linearRampToValueAtTime(0, time + duration);
        }
      }, duration);
    }

    async function testSound() {
      await enable();
      playScream(PREVIEW_DURATION);
    }

    function startScream() {
      return playScream();
    }

    function playCast() {
      return playCue(({ time, output, createTone }) => {
        createTone('sine', 530, 1060, 0.13, output);
        createTone('sine', 788, 1588, 0.16, output);
        output.gain.setValueAtTime(0, time);
        output.gain.linearRampToValueAtTime(0.05, time + 0.016);
        output.gain.linearRampToValueAtTime(0, time + 0.2);
      }, 0.2);
    }

    function playEarly() {
      return playCue(({ time, output, createTone }) => {
        createTone('sine', 290, 225, 0.12, output);
        output.gain.setValueAtTime(0, time);
        output.gain.linearRampToValueAtTime(0.06, time + 0.012);
        output.gain.linearRampToValueAtTime(0, time + 0.14);
      }, 0.14);
    }

    return { enable, setVolume, testSound, startScream, stop, playCast, playEarly };
  }

  return { createAudio };
});
