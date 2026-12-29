// SoulsAudioEngine.js — 决策 #132 Wave 2 防 IDM .ftaud WebAudio 音频驱动与程序化合成兜底（<=175L）。
// 仅在 commercialAvailable=true 时拉取 /shared-assets/audio/commercial-audio/*.ftaud（ArrayBuffer -> decodeAudioData），确保 --no-commercial 0 404。

const AUDIO_URLS = Object.freeze({
  bgmExplore: '/shared-assets/audio/commercial-audio/bgm/bgm_explore_lost_alone.ftaud',
  bgmBoss: '/shared-assets/audio/commercial-audio/bgm/bgm_combat_boss_fast.ftaud',
  whoosh: '/shared-assets/audio/commercial-audio/sfx/sfx_melee_arrow_whoosh.ftaud',
  hit: '/shared-assets/audio/commercial-audio/sfx/sfx_melee_hit_target.ftaud',
  metal: '/shared-assets/audio/commercial-audio/sfx/sfx_metal_crash_02.ftaud',
  slam: '/shared-assets/audio/commercial-audio/sfx/sfx_rock_slam_01.ftaud',
  stagger: '/shared-assets/audio/commercial-audio/sfx/sfx_stun_daze.ftaud',
  grace: '/shared-assets/audio/commercial-audio/sfx/sfx_pickup_sparkle.ftaud',
  victory: '/shared-assets/audio/commercial-audio/sfx/sfx_wave_cheer_01.ftaud',
});

export function createSoulsAudioEngine({ commercialAvailable = false } = {}) {
  let audioCtx = null;
  const audioBuffers = new Map();
  let currentBgmKey = '';
  let currentBgmSource = null;
  let desiredBgmKey = 'bgmExplore';
  let audioLoadStarted = false;
  let disposed = false;

  function switchBgm(nextKey) {
    desiredBgmKey = nextKey;
    if (!audioCtx || audioCtx.state !== 'running') return;
    const buf = audioBuffers.get(nextKey);
    if (!buf || currentBgmKey === nextKey) return;
    if (currentBgmSource) {
      try {
        currentBgmSource.stop();
      } catch (err) {
        console.debug?.('[SoulsAudio] bgm stop:', err?.message || err);
      }
    }
    const src = audioCtx.createBufferSource();
    const gain = audioCtx.createGain();
    src.buffer = buf;
    src.loop = true;
    gain.gain.setValueAtTime(0.01, audioCtx.currentTime);
    gain.gain.linearRampToValueAtTime(nextKey === 'bgmBoss' ? 0.28 : 0.20, audioCtx.currentTime + 1.2);
    src.connect(gain).connect(audioCtx.destination);
    src.start(0);
    currentBgmSource = src;
    currentBgmKey = nextKey;
  }

  function ensureAudioUnlocked() {
    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Ctor) return null;
    if (!audioCtx) audioCtx = new Ctor();
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch((err) => console.debug?.('[SoulsAudio] resume:', err?.message || err));
    }
    if (commercialAvailable && !audioLoadStarted) {
      audioLoadStarted = true;
      Object.entries(AUDIO_URLS).forEach(async ([key, url]) => {
        try {
          const resp = await fetch(url);
          if (!resp.ok) return;
          const arr = await resp.arrayBuffer();
          const decoded = await audioCtx.decodeAudioData(arr);
          if (!disposed) {
            audioBuffers.set(key, decoded);
            if (key === desiredBgmKey && currentBgmKey !== desiredBgmKey) switchBgm(desiredBgmKey);
          }
        } catch (err) {
          console.debug?.('[SoulsAudio] decode skip:', key, err?.message || err);
        }
      });
    }
    return audioCtx;
  }

  function playProceduralTone(freq = 180, dur = 0.16, type = 'triangle', vol = 0.12) {
    if (!audioCtx || audioCtx.state !== 'running') return;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq * 0.45), audioCtx.currentTime + dur);
    gain.gain.setValueAtTime(vol, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + dur);
  }

  function playSfx(key, volume = 0.45, fallbackFreq = 220) {
    if (!audioCtx || audioCtx.state !== 'running') return;
    const buf = audioBuffers.get(key);
    if (buf) {
      const src = audioCtx.createBufferSource();
      const gain = audioCtx.createGain();
      src.buffer = buf;
      gain.gain.value = volume;
      src.connect(gain).connect(audioCtx.destination);
      src.start(0);
    } else {
      playProceduralTone(fallbackFreq, 0.18, key === 'slam' ? 'sawtooth' : 'triangle', volume * 0.25);
    }
  }

  function dispose() {
    disposed = true;
    if (currentBgmSource) {
      try {
        currentBgmSource.stop();
      } catch (err) {
        console.debug?.('[SoulsAudio] dispose:', err?.message || err);
      }
    }
    if (audioCtx && typeof audioCtx.close === 'function') {
      audioCtx.close().catch((err) => console.debug?.('[SoulsAudio] close:', err?.message || err));
    }
  }

  return {
    ensureAudioUnlocked,
    playSfx,
    switchBgm,
    getState: () => ({
      currentBgmKey,
      unlocked: Boolean(audioCtx && audioCtx.state === 'running'),
      loadedClips: audioBuffers.size,
    }),
    dispose,
  };
}
