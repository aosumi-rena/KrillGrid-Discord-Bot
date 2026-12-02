const cues = {
  dive: [[294, 0, .08], [220, .055, .095], [165, .12, .14]],
  accepted: [[392, 0, .11], [523, .07, .16]],
  rare: [[392, 0, .11], [523, .065, .12], [659, .13, .14], [784, .21, .21]],
  retry: [[196, 0, .085], [147, .07, .12]],
  empty: [[220, 0, .09], [131, .08, .18]],
  complete: [[330, 0, .14], [440, .1, .14], [523, .2, .16], [659, .3, .23]],
};

const preferenceKey = 'krillgrid.sound';

export function createSounds(control) {
  const Audio = window.AudioContext ?? window.webkitAudioContext;
  let enabled = true;
  let context;
  let output;
  try { enabled = localStorage.getItem(preferenceKey) !== 'off'; } catch {}

  function unlock() {
    if (!enabled || !Audio) return;
    try {
      if (!context) {
        context = new Audio();
        output = context.createGain();
        output.gain.value = .15;
        output.connect(context.destination);
      }
      if (context.state === 'suspended') void context.resume().catch(() => {});
    } catch {}
  }

  function play(cue) {
    if (!enabled || !output || context.state === 'closed' || document.hidden) return;
    const start = context.currentTime + .01;
    for (const [frequency, offset, duration] of cues[cue]) {
      const at = start + offset;
      const tone = context.createOscillator();
      const envelope = context.createGain();
      tone.type = 'triangle';
      tone.frequency.value = frequency;
      envelope.gain.setValueAtTime(.001, at);
      envelope.gain.linearRampToValueAtTime(.32, at + .012);
      envelope.gain.exponentialRampToValueAtTime(.001, at + duration);
      tone.connect(envelope);
      envelope.connect(output);
      tone.start(at);
      tone.stop(at + duration);
      tone.onended = () => { tone.disconnect(); envelope.disconnect(); };
    }
  }

  const showPreference = () => control.setAttribute('aria-pressed', String(enabled));
  control.hidden = !Audio;
  showPreference();
  control.addEventListener('click', () => {
    enabled = !enabled;
    try { localStorage.setItem(preferenceKey, enabled ? 'on' : 'off'); } catch {}
    showPreference();
    if (output) output.gain.value = enabled ? .15 : 0;
    if (enabled) {
      unlock();
      play('accepted');
    }
  });
  return { unlock, play };
}
