export type SoundEffect =
  | 'quest_start'
  | 'quest_stop'
  | 'quest_finish'
  | 'quest_fail'
  | 'coin_received'
  | 'new_goal'
  | 'new_reward'
  | 'notification';

let audioCtx: AudioContext | null = null;
let globalSoundEnabled = true;

export function setGlobalSoundEnabled(enabled: boolean): void {
  globalSoundEnabled = enabled;
}

export function isGlobalSoundEnabled(): boolean {
  return globalSoundEnabled;
}

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

function playTone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  type: OscillatorType = 'sine',
  gainPeak = 0.16,
): void {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

export function playSound(effect: SoundEffect, force = false): void {
  if (!force && !globalSoundEnabled) return;
  const ctx = getContext();
  if (!ctx) return;

  switch (effect) {
    case 'quest_start':
      playTone(ctx, 523.25, 0, 0.12, 'triangle', 0.18);
      playTone(ctx, 659.25, 0.1, 0.12, 'triangle', 0.18);
      playTone(ctx, 783.99, 0.2, 0.18, 'triangle', 0.2);
      break;
    case 'quest_stop':
      playTone(ctx, 523.25, 0, 0.12, 'sine', 0.14);
      playTone(ctx, 392.0, 0.11, 0.18, 'sine', 0.12);
      break;
    case 'quest_finish':
      playTone(ctx, 523.25, 0, 0.1, 'triangle', 0.18);
      playTone(ctx, 659.25, 0.09, 0.1, 'triangle', 0.18);
      playTone(ctx, 783.99, 0.18, 0.1, 'triangle', 0.18);
      playTone(ctx, 1046.5, 0.28, 0.3, 'triangle', 0.22);
      break;
    case 'quest_fail':
      playTone(ctx, 329.63, 0, 0.16, 'sawtooth', 0.14);
      playTone(ctx, 261.63, 0.16, 0.18, 'sawtooth', 0.14);
      playTone(ctx, 196.0, 0.34, 0.28, 'sawtooth', 0.12);
      break;
    case 'coin_received':
      playTone(ctx, 987.77, 0, 0.08, 'sine', 0.18);
      playTone(ctx, 1318.51, 0.07, 0.22, 'sine', 0.2);
      break;
    case 'new_goal':
      playTone(ctx, 587.33, 0, 0.1, 'triangle', 0.15);
      playTone(ctx, 880.0, 0.1, 0.16, 'triangle', 0.15);
      break;
    case 'new_reward':
      playTone(ctx, 659.25, 0, 0.09, 'sine', 0.15);
      playTone(ctx, 783.99, 0.08, 0.09, 'sine', 0.15);
      playTone(ctx, 987.77, 0.16, 0.18, 'sine', 0.17);
      break;
    case 'notification':
    default:
      playTone(ctx, 740, 0, 0.12, 'sine', 0.13);
      break;
  }
}
