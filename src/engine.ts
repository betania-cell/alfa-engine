// Alfa Engine v0.5 — reconhecimento de acordes a partir de áudio (sem IA, só processamento de sinal).
// Otimizado para violão dedilhado: acumulação por ataque forte, peso dos graves,
// preservação de acordes rápidos de passagem e absorção de baixos de antecipação no contratempo.

export type Quality = 'maj' | 'min' | '7' | 'maj7' | 'm7' | 'dim' | 'm7b5' | 'sus4' | '7sus4';
export type Spelling = 'auto' | 'sharp' | 'flat';

export interface Options {
  fftSize?: number;                          // padrão 16384 (≈0,37 s a 44,1 kHz)
  hop?: number;                              // padrão 4096
  switchPenalty?: number;                    // custo de troca de acorde; maior = cifra mais estável (padrão 0,5)
  seventhScale?: Partial<Record<Quality, number>>;
  minChordSeconds?: number;                  // acordes curtos sem ataque próprio são absorvidos (padrão 0,42 s)
  seventhPenalty?: number;                   // 0,05 = rica · 0,08 = equilibrada · 0,3 = tríades
  spelling?: Spelling;
  bpm?: number;                              // andamento informado (se omitido, é estimado)
  grid?: boolean;                            // alinhar na grade de batidas quando houver pulsação clara
  beatsPerBar?: number;                      // 4 (padrão), 2 (samba/pagode) ou 3 (valsa)
  gridMinConfidence?: number;                // confiança mínima do andamento para usar grade (padrão 0,12)
  notation?: 'intl' | 'br';                  // 'br' = C7M, B7/4, Bm7(b5) · 'intl' = Cmaj7, B7sus4, Bm7b5
  fingerstyleMode?: boolean;                 // ativa acumulação por ataque + filtro de antecipação (padrão: true)
  anticipationMaxSeconds?: number;           // janela máxima de absorção de baixo de antecipação (padrão: 0,48 s)
}

export interface ChordEvent {
  start: number;                             // segundos
  end: number;                               // segundos
  name: string;                              // "Am7", "C/E", "N" (sem acorde)
  root: number | null;                       // 0=C ... 11=B
  quality: Quality | null;
  bass: number | null;                       // nota do baixo, se diferente da fundamental
  confidence: number;                        // 0..1
  absorbedAnticipation?: boolean;            // true se absorveu baixo de antecipação no contratempo
}

export interface Tempo {
  bpm: number;
  confidence: number;
  candidates: number[];
  beats: number[];
}

export interface Analysis {
  events: ChordEvent[];
  key: { tonic: number; mode: 'major' | 'minor'; name: string; confidence: number };
  tuningCents: number;
  duration: number;
  tempo?: Tempo;
  gridUsed?: boolean;
  bars?: number[];
  beatsPerBar?: number;
}

// ---------- FFT ----------
function fftInPlace(re: Float64Array, im: Float64Array, cos: Float64Array, sin: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0, t = 0; k < half; k++, t += step) {
        const a = i + k;
        const b = a + half;
        const xr = re[b] * cos[t] + im[b] * sin[t];
        const xi = im[b] * cos[t] - re[b] * sin[t];
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
    }
  }
}

// ---------- Modelos de acordes ----------
const QUALITIES: { q: Quality; tones: number[]; suffix: string; br?: string }[] = [
  { q: 'maj',    tones: [0, 4, 7],      suffix: '' },
  { q: 'min',    tones: [0, 3, 7],      suffix: 'm' },
  { q: '7',      tones: [0, 4, 7, 10],  suffix: '7' },
  { q: 'maj7',   tones: [0, 4, 7, 11],  suffix: 'maj7',   br: '7M' },
  { q: 'm7',     tones: [0, 3, 7, 10],  suffix: 'm7' },
  { q: 'dim',    tones: [0, 3, 6],      suffix: 'dim' },
  { q: 'm7b5',   tones: [0, 3, 6, 10],  suffix: 'm7b5',   br: 'm7(b5)' },
  { q: 'sus4',   tones: [0, 5, 7],      suffix: 'sus4' },
  { q: '7sus4',  tones: [0, 5, 7, 10],  suffix: '7sus4',  br: '7/4' },
];

const HARMONICS: [number, number][] = [
  [0, 1], [0, 0.65], [7, 0.42], [0, 0.27], [4, 0.18], [7, 0.12], [10, 0.08]
];

const TEMPLATES: Float64Array[] = QUALITIES.map(({ tones }) => {
  const t = new Float64Array(12);
  tones.forEach((iv, idx) => {
    const toneWeight = idx === 0 ? 1 : (iv === 10 || iv === 11 ? 0.7 : 0.85);
    for (const [offset, w] of HARMONICS) {
      t[(iv + offset) % 12] += toneWeight * w;
    }
  });
  let norm = 0;
  for (const v of t) norm += v * v;
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < 12; i++) t[i] /= norm;
  return t;
});

const BASS_BONUS = 0.055;
const FOREIGN_BASS = 0.075;
const RARE_EXTRA: Partial<Record<Quality, number>> = { sus4: 0.06, '7sus4': 0.02, dim: 0.05 };
const SEVENTH_SCALE: Partial<Record<Quality, number>> = { '7': 1, maj7: 1.5, m7: 0.5, m7b5: 1, '7sus4': 1 };

const penaltyFor = (seventh: number, scale: Partial<Record<Quality, number>> = {}): number[] =>
  QUALITIES.map(({ q, tones }) =>
    (tones.length > 3 ? seventh * (scale[q] ?? SEVENTH_SCALE[q] ?? 1) : 0) + (RARE_EXTRA[q] ?? 0)
  );

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const COMMON_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

// ---------- Tonalidade (perfis de Krumhansl) ----------
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function pearson(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let ma = 0, mb = 0;
  for (let i = 0; i < 12; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= 12;
  mb /= 12;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

function estimateKey(chroma: Float64Array, names: readonly string[]) {
  const scores: { tonic: number; mode: 'major' | 'minor'; r: number }[] = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    const rot = new Float64Array(12);
    for (let i = 0; i < 12; i++) rot[i] = chroma[(i + tonic) % 12];
    scores.push({ tonic, mode: 'major', r: pearson(rot, MAJOR_PROFILE) });
    scores.push({ tonic, mode: 'minor', r: pearson(rot, MINOR_PROFILE) });
  }
  scores.sort((x, y) => y.r - x.r);
  const best = scores[0];
  return {
    tonic: best.tonic,
    mode: best.mode,
    confidence: Math.max(0, best.r - scores[1].r),
    names
  };
}

function namesForKey(tonic: number, mode: 'major' | 'minor', spelling: Spelling): readonly string[] {
  if (spelling === 'sharp') return SHARP_NAMES;
  if (spelling === 'flat') return FLAT_NAMES;
  const flatMajor = [5, 10, 3, 8, 1, 6];
  const flatMinor = [2, 7, 0, 5, 10, 3];
  if (mode === 'major') {
    if (tonic === 0) return COMMON_NAMES;
    return flatMajor.includes(tonic) ? FLAT_NAMES : SHARP_NAMES;
  }
  return flatMinor.includes(tonic) ? FLAT_NAMES : SHARP_NAMES;
}

function twiddles(n: number) {
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  return { cos, sin };
}

/** Envelope de ataques (fluxo espectral total, grave e agudo) para detectar dedilhado e polegar. */
function onsetEnvelope(samples: Float32Array, sampleRate: number) {
  const n = 2048;
  const hop = Math.max(128, Math.round(sampleRate * 0.0116));
  const { cos, sin } = twiddles(n);
  const win = new Float64Array(n);
  for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);

  const frames = Math.max(0, Math.floor((samples.length - n) / hop));
  const binHz = sampleRate / n;
  const kBassMax = Math.max(3, Math.floor(240 / binHz));
  const kMax = Math.min(n / 2 - 1, Math.floor(6000 / binHz));

  const env = new Float64Array(frames);
  const bassEnv = new Float64Array(frames);
  const upperEnv = new Float64Array(frames);

  const re = new Float64Array(n);
  const im = new Float64Array(n);
  let prev = new Float64Array(kMax + 1);
  let cur = new Float64Array(kMax + 1);

  for (let f = 0; f < frames; f++) {
    const off = f * hop;
    for (let i = 0; i < n; i++) {
      re[i] = samples[off + i] * win[i];
      im[i] = 0;
    }
    fftInPlace(re, im, cos, sin);
    for (let k = 2; k <= kMax; k++) {
      cur[k] = Math.log(1 + 100 * Math.hypot(re[k], im[k]));
    }
    if (f > 0) {
      let bFlux = 0;
      let uFlux = 0;
      for (let k = 2; k <= kMax; k++) {
        const diff = Math.max(0, cur[k] - prev[k]);
        if (k <= kBassMax) bFlux += diff * 1.6;
        else uFlux += diff;
      }
      bassEnv[f] = bFlux;
      upperEnv[f] = uFlux;
      env[f] = bFlux + uFlux;
    }
    [prev, cur] = [cur, prev];
  }

  const sm = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    let a = 0, c = 0;
    for (let d = -1; d <= 1; d++) {
      const j = i + d;
      if (j >= 0 && j < frames) {
        a += env[j];
        c++;
      }
    }
    sm[i] = a / c;
  }

  let mean = 0;
  for (const v of sm) mean += v;
  mean /= Math.max(1, frames);
  let sd = 0;
  for (const v of sm) sd += (v - mean) * (v - mean);
  sd = Math.sqrt(sd / Math.max(1, frames)) || 1;
  for (let i = 0; i < frames; i++) sm[i] = (sm[i] - mean) / sd;

  return { env: sm, bassEnv, upperEnv, fps: sampleRate / hop, hop };
}

function estimateBpm(env: Float64Array, fps: number) {
  const F = env.length;
  const ac = (lag: number) => {
    let s = 0;
    for (let i = 0; i + lag < F; i++) s += env[i] * env[i + lag];
    return s / Math.max(1, F - lag);
  };
  const ac0 = ac(0) || 1;
  const val = (bpm: number) => {
    const lag = (fps * 60) / bpm;
    const l0 = Math.floor(lag);
    const fr = lag - l0;
    return (ac(l0) * (1 - fr) + ac(l0 + 1) * fr) / ac0;
  };

  const scored: { bpm: number; r: number; w: number }[] = [];
  for (let bpm = 50; bpm <= 180; bpm += 0.5) {
    const r = val(bpm);
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 90) / 0.8, 2));
    scored.push({ bpm, r, w: r * prior });
  }
  let best = scored[0];
  for (const c of scored) if (c.w > best.w) best = c;

  let bb = best.bpm, bw = best.w, br = best.r;
  for (let bpm = best.bpm - 0.5; bpm <= best.bpm + 0.5; bpm += 0.1) {
    if (bpm < 50 || bpm > 180) continue;
    const r = val(bpm);
    const w = r * Math.exp(-0.5 * Math.pow(Math.log2(bpm / 90) / 0.8, 2));
    if (w > bw) {
      bw = w;
      bb = bpm;
      br = r;
    }
  }

  const cands: number[] = [];
  if (bb * 2 <= 180) cands.push(Math.round(bb * 2 * 10) / 10);
  if (bb / 2 >= 50) cands.push(Math.round((bb / 2) * 10) / 10);

  return {
    bpm: Math.round(bb * 10) / 10,
    confidence: Math.max(0, Math.min(1, br)),
    candidates: cands
  };
}

function trackBeats(env: Float64Array, fps: number, bpm: number, hopSec: number): number[] {
  const F = env.length;
  if (F < 4) return [];
  const P = (fps * 60) / bpm;
  const ALPHA = 100;
  const C = new Float64Array(F);
  const from = new Int32Array(F).fill(-1);

  for (let t = 0; t < F; t++) {
    let best = -1e18;
    let arg = -1;
    const lo = Math.max(0, Math.round(t - 2 * P));
    const hi = Math.round(t - P / 2);
    for (let u = lo; u <= hi; u++) {
      if (u < 0 || u >= t) continue;
      const d = Math.log((t - u) / P);
      const v = C[u] - ALPHA * d * d;
      if (v > best) {
        best = v;
        arg = u;
      }
    }
    if (arg >= 0 && best > 0) {
      C[t] = env[t] + best;
      from[t] = arg;
    } else {
      C[t] = env[t];
    }
  }

  let end = Math.max(0, F - Math.round(P));
  for (let t = end; t < F; t++) if (C[t] > C[end]) end = t;

  const idx: number[] = [];
  for (let t = end; t >= 0; t = from[t]) {
    idx.push(t);
    if (from[t] < 0) break;
  }
  idx.reverse();
  return idx.map(i => i * hopSec);
}

export function analyzeTempo(samples: Float32Array, sampleRate: number, bpmHint?: number): Tempo {
  const { env, fps, hop } = onsetEnvelope(samples, sampleRate);
  if (env.length < 50) return { bpm: bpmHint ?? 90, confidence: 0, candidates: [], beats: [] };
  const est = estimateBpm(env, fps);
  const bpm = bpmHint && bpmHint > 0 ? bpmHint : est.bpm;
  const hopSec = hop / sampleRate;
  const beats = trackBeats(env, fps, bpm, hopSec).map(t => t + 1024 / sampleRate);
  return { bpm, confidence: est.confidence, candidates: bpmHint ? [est.bpm] : est.candidates, beats };
}

/** Detecta ataques estruturais de dedilhado (polegar / nova ideia harmônica), ignorando notas internas do arpejo. */
function detectFingerstyleOnsets(
  env: Float64Array,
  bassEnv: Float64Array,
  upperEnv: Float64Array,
  hopSec: number,
  duration: number
): { time: number; isHarmonicAttack: boolean; bassOnly: boolean }[] {
  const F = env.length;
  if (F === 0) return [{ time: 0, isHarmonicAttack: true, bassOnly: false }];

  const minGap = Math.max(1, Math.round(0.20 / hopSec)); // permite acordes rápidos de passagem (~200ms)
  const localWin = Math.max(2, Math.round(0.75 / hopSec));
  const rawPeaks: number[] = [];
  let last = -minGap;

  for (let i = 2; i < F - 2; i++) {
    if (i - last < minGap) continue;
    if (env[i] > env[i - 1] && env[i] >= env[i + 1] && env[i] > 0.65) {
      let sum = 0, cnt = 0;
      for (let k = Math.max(0, i - localWin); k <= Math.min(F - 1, i + localWin); k++) {
        sum += env[k];
        cnt++;
      }
      const mean = cnt > 0 ? sum / cnt : 0;
      if (env[i] > mean + 0.55) {
        rawPeaks.push(i);
        last = i;
      }
    }
  }

  // Mantém ataques com força próxima ao pico local (polegar / troca de acorde), filtrando arpejo interno
  const reach = Math.max(2, Math.round(1.0 / hopSec));
  const strongPeaks = rawPeaks.filter(i => {
    let localMax = env[i];
    for (const j of rawPeaks) {
      if (Math.abs(j - i) <= reach && env[j] > localMax) localMax = env[j];
    }
    return env[i] >= localMax * 0.56;
  });

  const times: number[] = [0];
  for (const p of strongPeaks) {
    const t = p * hopSec;
    if (t > 0.25 && t < duration - 0.15) {
      if (t - times[times.length - 1] >= 0.20) times.push(t);
    }
  }

  return times.map(t => {
    const center = Math.min(F - 1, Math.max(0, Math.round(t / hopSec)));
    let bSum = 0, uSum = 0;
    for (let k = Math.max(0, center - 1); k <= Math.min(F - 1, center + 3); k++) {
      bSum += bassEnv[k];
      uSum += upperEnv[k];
    }
    const tot = bSum + uSum;
    const upperRatio = tot > 0 ? uSum / tot : 0.5;
    return {
      time: t,
      isHarmonicAttack: upperRatio >= 0.30,
      bassOnly: upperRatio < 0.30 && bSum > 0
    };
  });
}

// ---------- Análise Principal ----------
export function analyzeChords(samples: Float32Array, sampleRate: number, opts: Options = {}): Analysis {
  const N = opts.fftSize ?? 16384;
  const hop = opts.hop ?? 2048; // passo mais fino (2048 ≈ 46ms a 44.1kHz) para capturar arpejos e passagens rápidas
  const lambda = opts.switchPenalty ?? 0.45;
  const spelling = opts.spelling ?? 'auto';
  const fingerstyleMode = opts.fingerstyleMode ?? true;
  const anticipationMaxSeconds = opts.anticipationMaxSeconds ?? 0.48;
  const PENALTY = penaltyFor(opts.seventhPenalty ?? 0.08, opts.seventhScale);
  const duration = samples.length / sampleRate;

  const cos = new Float64Array(N / 2);
  const sin = new Float64Array(N / 2);
  for (let i = 0; i < N / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / N);
    sin[i] = Math.sin((2 * Math.PI * i) / N);
  }
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);

  const binHz = sampleRate / N;
  const kLo = Math.max(2, Math.floor(35 / binHz));
  const kHi = Math.min(N / 2 - 2, Math.ceil(2200 / binHz));
  const T = Math.max(0, Math.floor((samples.length - N) / hop) + 1);
  if (T === 0) {
    return {
      events: [],
      key: { tonic: 0, mode: 'major', name: 'C', confidence: 0 },
      tuningCents: 0,
      duration
    };
  }

  // 1) Espectros e energia por quadro
  const mags: Float32Array[] = [];
  const rms = new Float64Array(T);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let t = 0; t < T; t++) {
    const off = t * hop;
    let e = 0;
    for (let i = 0; i < N; i++) {
      const v = samples[off + i];
      re[i] = v * win[i];
      im[i] = 0;
      e += v * v;
    }
    rms[t] = Math.sqrt(e / N);
    fftInPlace(re, im, cos, sin);
    const m = new Float32Array(kHi - kLo + 1);
    for (let k = kLo; k <= kHi; k++) m[k - kLo] = Math.hypot(re[k], im[k]);
    mags.push(m);
  }

  // 2) Afinação
  let sx = 0, sy = 0;
  for (let t = 0; t < T; t += 2) {
    const m = mags[t];
    let mx = 0;
    for (let i = 0; i < m.length; i++) if (m[i] > mx) mx = m[i];
    const thr = mx * 0.1;
    for (let i = 1; i < m.length - 1; i++) {
      const k = i + kLo;
      const f0 = k * binHz;
      if (f0 < 100 || f0 > 2000 || m[i] < thr || m[i] < m[i - 1] || m[i] < m[i + 1]) continue;
      const a = Math.log(m[i - 1] + 1e-9);
      const b = Math.log(m[i] + 1e-9);
      const c = Math.log(m[i + 1] + 1e-9);
      const denom = (a - 2 * b + c);
      const d = denom !== 0 ? 0.5 * (a - c) / denom : 0;
      const midi = 69 + 12 * Math.log2(((k + d) * binHz) / 440);
      const ang = 2 * Math.PI * (midi - Math.round(midi));
      sx += m[i] * Math.cos(ang);
      sy += m[i] * Math.sin(ang);
    }
  }
  const tuning = sx === 0 && sy === 0 ? 0 : Math.atan2(sy, sx) / (2 * Math.PI);

  // 3) Cromagrama (100–2000 Hz) e graves (70–240 Hz para violão + 35–70 Hz subgrave)
  const chromaPc = new Int8Array(mags[0].length).fill(-1);
  const chromaW = new Float64Array(mags[0].length);
  const bassPc = new Int8Array(mags[0].length).fill(-1);
  const bassW = new Float64Array(mags[0].length);

  for (let i = 0; i < chromaPc.length; i++) {
    const f = (i + kLo) * binHz;
    const midi = 69 + 12 * Math.log2(f / 440) - tuning;
    const r = Math.round(midi);
    const w = Math.max(0, 1 - Math.abs(midi - r) * 1.6);
    const pc = ((r % 12) + 12) % 12;
    if (f >= 100 && f <= 2000) {
      chromaPc[i] = pc;
      chromaW[i] = w;
    }
    if (f >= 35 && f <= 240) {
      bassPc[i] = pc;
      bassW[i] = f >= 70 ? w * 1.35 : w * 0.85; // prioriza cordas graves reais do violão (E2=82Hz até B3=246Hz)
    }
  }

  const chroma: Float64Array[] = [];
  const bass: Float64Array[] = [];
  for (let t = 0; t < T; t++) {
    const c = new Float64Array(12);
    const b = new Float64Array(12);
    const m = mags[t];
    for (let i = 0; i < m.length; i++) {
      const v = Math.sqrt(m[i]);
      if (chromaPc[i] >= 0) c[chromaPc[i]] += v * chromaW[i];
      if (bassPc[i] >= 0) b[bassPc[i]] += v * bassW[i];
    }
    chroma.push(c);
    bass.push(b);
  }

  // 4) Silêncio e força do baixo
  const sorted = Array.from(rms).sort((x, y) => x - y);
  const loud = sorted[Math.floor(sorted.length * 0.9)] || 1e-9;
  const silent = (t: number) => rms[t] / loud < 0.08;

  const bassPeak = new Float64Array(T);
  for (let t = 0; t < T; t++) {
    let m = 0;
    for (let i = 0; i < 12; i++) if (bass[t][i] > m) m = bass[t][i];
    bassPeak[t] = m;
  }
  const bassSortedAll = Array.from(bassPeak).sort((x, y) => x - y);
  const bassLoud = bassSortedAll[Math.floor(bassSortedAll.length * 0.9)] || 1e-9;

  // 4c) Ataques do dedilhado (soma das notas entre ataques fortes sem resíduo do acorde anterior)
  const onsetData = onsetEnvelope(samples, sampleRate);
  const fingerOnsets = fingerstyleMode
    ? detectFingerstyleOnsets(onsetData.env, onsetData.bassEnv, onsetData.upperEnv, onsetData.hop / sampleRate, duration)
    : [];

  const frameCenter = (t: number) => (t * hop + N / 2) / sampleRate;
  const frameSec0 = hop / sampleRate;

  // Acumulador de dedilhado: reinicia nos ataques fortes para somar as notas do arpejo atual
  const effectiveChroma: Float64Array[] = [];
  const effectiveBass: Float64Array[] = [];
  if (fingerstyleMode && fingerOnsets.length > 1) {
    let onsetIdx = 0;
    let accC = new Float64Array(12);
    let accB = new Float64Array(12);
    for (let t = 0; t < T; t++) {
      const tc = frameCenter(t);
      while (onsetIdx + 1 < fingerOnsets.length && tc >= fingerOnsets[onsetIdx + 1].time) {
        onsetIdx++;
        accC = new Float64Array(12); // reset de memória no ataque
        accB = new Float64Array(12);
      }
      // Decaimento suave dentro do mesmo arpejo para somar cordas tocadas em sequência
      for (let i = 0; i < 12; i++) {
        accC[i] = accC[i] * 0.72 + chroma[t][i];
        accB[i] = accB[i] * 0.65 + bass[t][i];
      }
      effectiveChroma.push(new Float64Array(accC));
      effectiveBass.push(new Float64Array(accB));
    }
  } else {
    for (let t = 0; t < T; t++) {
      effectiveChroma.push(chroma[t]);
      effectiveBass.push(bass[t]);
    }
  }

  // 5) Pontuação por quadro
  const S = 1 + QUALITIES.length * 12;
  const NO_CHORD_SCORE = 0.4;
  const score: Float64Array[] = [];
  const bassNorm: Float64Array[] = [];
  const unitChroma: Float64Array[] = [];

  for (let t = 0; t < T; t++) {
    const sc = new Float64Array(S);
    const c = effectiveChroma[t];
    let n2 = 0;
    for (let i = 0; i < 12; i++) n2 += c[i] * c[i];
    const nrm = Math.sqrt(n2) || 1;
    const u = new Float64Array(12);
    for (let i = 0; i < 12; i++) u[i] = c[i] / nrm;
    unitChroma.push(u);

    const bVec = effectiveBass[t];
    let bmax = 0;
    for (let i = 0; i < 12; i++) if (bVec[i] > bmax) bmax = bVec[i];
    const bn = new Float64Array(12);
    if (bmax > 0) for (let i = 0; i < 12; i++) bn[i] = bVec[i] / bmax;
    bassNorm.push(bn);

    if (silent(t)) {
      sc[0] = 1;
      score.push(sc);
      continue;
    }

    sc[0] = NO_CHORD_SCORE;
    let strongBass = -1;
    if (bassPeak[t] >= 0.2 * bassLoud) {
      let b = 0;
      for (let i = 1; i < 12; i++) if (bn[i] > bn[b]) b = i;
      strongBass = b;
    }

    for (let q = 0; q < QUALITIES.length; q++) {
      const tpl = TEMPLATES[q];
      for (let r = 0; r < 12; r++) {
        let dot = 0;
        for (let i = 0; i < 12; i++) dot += u[(i + r) % 12] * tpl[i];
        const foreign = strongBass >= 0 && !QUALITIES[q].tones.includes((strongBass - r + 12) % 12)
          ? FOREIGN_BASS
          : 0;
        sc[1 + q * 12 + r] = dot - PENALTY[q] + BASS_BONUS * bn[r] - foreign;
      }
    }
    score.push(sc);
  }

  // 6) Viterbi
  const viterbi = (scores: Float64Array[], cost: (k: number) => number): Uint8Array => {
    const n = scores.length;
    const dp = new Float64Array(S);
    const back: Uint8Array[] = [];
    for (let s = 0; s < S; s++) dp[s] = scores[0][s];

    for (let t = 1; t < n; t++) {
      let bestS = 0;
      for (let s = 1; s < S; s++) if (dp[s] > dp[bestS]) bestS = s;
      const jump = dp[bestS] - cost(t);
      const bp = new Uint8Array(S);
      const next = new Float64Array(S);
      for (let s = 0; s < S; s++) {
        if (dp[s] >= jump) {
          next[s] = dp[s] + scores[t][s];
          bp[s] = s;
        } else {
          next[s] = jump + scores[t][s];
          bp[s] = bestS;
        }
      }
      dp.set(next);
      back.push(bp);
    }

    const out = new Uint8Array(n);
    let cur = 0;
    for (let s = 1; s < S; s++) if (dp[s] > dp[cur]) cur = s;
    out[n - 1] = cur;
    for (let t = n - 1; t >= 1; t--) {
      cur = back[t - 1][cur];
      out[t - 1] = cur;
    }
    return out;
  };

  // 6a) Grade de batidas
  const tempo = opts.grid === false ? undefined : analyzeTempo(samples, sampleRate, opts.bpm);
  const useGrid = !!tempo && tempo.beats.length >= 4 && (opts.bpm !== undefined || tempo.confidence >= (opts.gridMinConfidence ?? 0.12));
  let edges: number[] = [];
  let barTimes: number[] = [];
  const bpb = [2, 3, 4].includes(opts.beatsPerBar ?? 4) ? (opts.beatsPerBar ?? 4) : 4;
  let path: Uint8Array;

  if (useGrid && tempo) {
    const B = tempo.beats.slice();
    {
      const P0 = 60 / tempo.bpm;
      const p0 = viterbi(score, () => lambda);
      const ch: number[] = [];
      for (let t = 1; t < T; t++) if (p0[t] !== p0[t - 1]) ch.push((frameCenter(t - 1) + frameCenter(t)) / 2);
      if (ch.length >= 4) {
        const costOf = (sh: number) => {
          let c = 0;
          for (const x of ch) {
            let m = 1e9;
            for (const b of B) {
              const d = Math.abs(x - (b + sh));
              if (d < m) m = d;
            }
            c += m;
          }
          return c / ch.length;
        };
        let bestSh = 0, bestC = costOf(0);
        for (let sh = -P0 / 2; sh <= P0 / 2; sh += 0.02) {
          const c = costOf(sh);
          if (c < bestC) {
            bestC = c;
            bestSh = sh;
          }
        }
        if (Math.abs(bestSh) >= 0.2 * P0 && bestC < costOf(0) - 0.04) {
          for (let i = 0; i < B.length; i++) B[i] += bestSh;
        }
      }
    }

    const per0 = Math.max(0.2, B[1] - B[0]);
    const perN = Math.max(0.2, B[B.length - 1] - B[B.length - 2]);
    while (B[0] > 0.6 * per0) B.unshift(B[0] - per0);
    while (B[B.length - 1] < duration - 0.6 * perN) B.push(B[B.length - 1] + perN);
    edges = B[0] > 0.02 ? [0, ...B] : B;
    if (edges[edges.length - 1] < duration - 0.02) edges.push(duration);

    const M = edges.length - 1;
    const segScore: Float64Array[] = [];
    let f0 = 0;
    for (let k = 0; k < M; k++) {
      const a0 = edges[k], b0 = edges[k + 1], len = b0 - a0;
      const margin = Math.min(0.10, len * 0.12);
      const sc = new Float64Array(S);
      let used = 0;
      for (let t = f0; t < T; t++) {
        const tc = frameCenter(t);
        if (tc < a0 + margin) {
          f0 = t;
          continue;
        }
        if (tc > b0 - margin) break;
        for (let s = 0; s < S; s++) sc[s] += score[t][s];
        used++;
      }
      if (used === 0) {
        const tn = Math.min(T - 1, Math.max(0, Math.round(((a0 + b0) / 2 - N / 2 / sampleRate) / frameSec0)));
        for (let s = 0; s < S; s++) sc[s] = score[tn][s];
        used = 1;
      }
      const nominal = Math.max(1, len / frameSec0);
      const mult = nominal / used;
      for (let s = 0; s < S; s++) sc[s] *= mult;
      segScore.push(sc);
    }

    const first = viterbi(segScore, () => lambda);
    const hist = new Array(bpb).fill(0);
    let changes = 0;
    for (let k = 1; k < M; k++) {
      if (first[k] !== first[k - 1]) {
        hist[k % bpb]++;
        changes++;
      }
    }
    let phase = 0;
    for (let i = 1; i < bpb; i++) if (hist[i] > hist[phase]) phase = i;
    const rel = (k: number) => (((k - phase) % bpb) + bpb) % bpb;

    // Custo menor no tempo forte, mas permitindo trocas rápidas antes do tempo forte no dedilhado
    const segPath = changes >= 4
      ? viterbi(segScore, (k) => lambda * (rel(k) === 0 ? 0.55 : (bpb % 2 === 0 && rel(k) % 2 === 0 ? 0.90 : 1.25)))
      : first;

    for (let k = 0; k < M; k++) if (rel(k) === 0) barTimes.push(edges[k]);

    path = new Uint8Array(T);
    let kk = 0;
    for (let t = 0; t < T; t++) {
      const tc = frameCenter(t);
      while (kk < M - 1 && tc >= edges[kk + 1]) kk++;
      path[t] = segPath[kk];
    }
  } else {
    path = viterbi(score, () => lambda);
  }

  // 6b) Absorção seletiva: protege acordes rápidos com ataque próprio (ex: 2 ou 3 acordes de passagem antes do principal),
  // absorvendo apenas borrados de transição sem ataque claro.
  const defaultMinSec = fingerstyleMode ? 0.24 : 0.5;
  const minFrames = Math.max(1, Math.ceil((opts.minChordSeconds ?? defaultMinSec) / frameSec0));

  const hasOwnAttack = (startFrame: number, endFrame: number): boolean => {
    if (!fingerstyleMode || fingerOnsets.length === 0) return false;
    const t0 = frameCenter(startFrame) - frameSec0 * 0.6;
    const t1 = frameCenter(endFrame) + frameSec0 * 0.4;
    return fingerOnsets.some(o => o.isHarmonicAttack && o.time >= t0 && o.time <= t1);
  };

  for (let guard = 0; guard < T; guard++) {
    const runs: { a: number; b: number }[] = [];
    for (let a = 0; a < T;) {
      let b = a;
      while (b + 1 < T && path[b + 1] === path[a]) b++;
      runs.push({ a, b });
      a = b + 1;
    }
    if (runs.length < 2) break;

    let k = -1;
    let shortest = minFrames;
    for (let i = 0; i < runs.length; i++) {
      const len = runs[i].b - runs[i].a + 1;
      if (len < shortest && !hasOwnAttack(runs[i].a, runs[i].b)) {
        shortest = len;
        k = i;
      }
    }
    if (k < 0) break;

    const r = runs[k];
    const prev = k > 0 ? path[runs[k - 1].a] : -1;
    const next = k + 1 < runs.length ? path[runs[k + 1].a] : -1;
    const sum = (st: number) => {
      let v = 0;
      for (let t = r.a; t <= r.b; t++) v += score[t][st];
      return v;
    };
    const pick = prev < 0 ? next : next < 0 ? prev : (sum(prev) >= sum(next) ? prev : next);
    for (let t = r.a; t <= r.b; t++) path[t] = pick;
  }

  // 7) Tonalidade
  const avg = new Float64Array(12);
  for (let t = 0; t < T; t++) {
    if (!silent(t)) {
      for (let i = 0; i < 12; i++) avg[i] += unitChroma[t][i];
    }
  }
  const k = estimateKey(avg, COMMON_NAMES);
  const names = namesForKey(k.tonic, k.mode, spelling);
  const keyName = names[k.tonic] + (k.mode === 'minor' ? 'm' : '');

  // 8) Eventos e baixos/inversões
  const frameSec = hop / sampleRate;
  const minRunFrames = Math.max(2, Math.round(0.9 / frameSec));
  const minRunFifth = Math.max(3, Math.round(1.8 / frameSec));
  const frameStart = (t: number) => (t * hop + N / 2 - hop / 2) / sampleRate;
  const frameEnd = (t: number) => (t * hop + N / 2 + hop / 2) / sampleRate;

  const bassLabel = new Int8Array(T).fill(-1);
  for (let t = 0; t < T; t++) {
    if (bassPeak[t] < 0.2 * bassLoud) continue;
    const sm = new Float64Array(12);
    for (let d = -1; d <= 1; d++) {
      const u = t + d;
      if (u >= 0 && u < T) {
        for (let i = 0; i < 12; i++) sm[i] += bassNorm[u][i];
      }
    }
    let best = 0;
    for (let i = 1; i < 12; i++) if (sm[i] > sm[best]) best = i;
    bassLabel[t] = sm[best] > 0 ? best : -1;
  }

  const events: ChordEvent[] = [];
  let t0 = 0;
  while (t0 < T) {
    let t1 = t0;
    while (t1 + 1 < T && path[t1 + 1] === path[t0]) t1++;
    const state = path[t0];
    if (state === 0) {
      events.push({
        start: frameStart(t0),
        end: frameEnd(t1),
        name: 'N',
        root: null,
        quality: null,
        bass: null,
        confidence: 0
      });
      t0 = t1 + 1;
      continue;
    }

    const q = Math.floor((state - 1) / 12);
    const root = (state - 1) % 12;
    const tones = QUALITIES[q].tones;

    const eff: number[] = [];
    for (let t = t0; t <= t1; t++) {
      eff.push(bassLabel[t] >= 0 ? bassLabel[t] : (eff.length > 0 ? eff[eff.length - 1] : -1));
    }

    const assigned: (number | null)[] = [];
    let r0 = t0;
    while (r0 <= t1) {
      let r1 = r0;
      while (r1 + 1 <= t1 && eff[r1 + 1 - t0] === eff[r0 - t0]) r1++;
      const lab = eff[r0 - t0];
      const interval = (lab - root + 12) % 12;
      const need = interval === 7 ? minRunFifth : minRunFrames;
      const isSlash = lab >= 0 && lab !== root && tones.includes(interval) && r1 - r0 + 1 >= need;
      for (let t = r0; t <= r1; t++) assigned[t - t0] = isSlash ? lab : null;
      r0 = r1 + 1;
    }

    for (let guard = 0; guard < t1 - t0 + 2; guard++) {
      const segs: { a: number; b: number; v: number | null }[] = [];
      for (let a = t0; a <= t1;) {
        let b = a;
        while (b + 1 <= t1 && assigned[b + 1 - t0] === assigned[a - t0]) b++;
        segs.push({ a, b, v: assigned[a - t0] });
        a = b + 1;
      }
      if (segs.length < 2) break;
      let k = -1;
      let shortest = minFrames;
      for (let i = 0; i < segs.length; i++) {
        const len = segs[i].b - segs[i].a + 1;
        if (len < shortest) {
          shortest = len;
          k = i;
        }
      }
      if (k < 0) break;
      const L = k > 0 ? segs[k - 1] : null;
      const R = k + 1 < segs.length ? segs[k + 1] : null;
      const into = !L ? R! : !R ? L : (L.v !== null && R.v === null ? L : R.v !== null && L.v === null ? R : (L.b - L.a >= R.b - R.a ? L : R));
      for (let t = segs[k].a; t <= segs[k].b; t++) assigned[t - t0] = into.v;
    }

    let s0 = t0;
    while (s0 <= t1) {
      let s1 = s0;
      while (s1 + 1 <= t1 && assigned[s1 + 1 - t0] === assigned[s0 - t0]) s1++;
      const bassNote = assigned[s0 - t0];
      let conf = 0;
      for (let t = s0; t <= s1; t++) {
        let dot = 0;
        for (let i = 0; i < 12; i++) dot += unitChroma[t][(i + root) % 12] * TEMPLATES[q][i];
        conf += dot;
      }
      conf /= s1 - s0 + 1;
      events.push({
        start: frameStart(s0),
        end: frameEnd(s1),
        root,
        quality: QUALITIES[q].q,
        bass: bassNote,
        confidence: Math.max(0, Math.min(1, conf)),
        name: names[root] + ((opts.notation === 'br' ? QUALIDADES_BR(q) : undefined) ?? QUALITIES[q].suffix) + (bassNote !== null ? '/' + names[bassNote] : ''),
      });
      s0 = s1 + 1;
    }
    t0 = t1 + 1;
  }

  events[0].start = 0;
  events[events.length - 1].end = duration;

  // Une trechos consecutivos idênticos
  const merged: ChordEvent[] = [];
  for (const ev of events) {
    const last = merged[merged.length - 1];
    if (last && last.name === ev.name) {
      last.end = ev.end;
      last.confidence = (last.confidence + ev.confidence) / 2;
    } else {
      merged.push({ ...ev });
    }
  }
  for (let i = 1; i < merged.length; i++) merged[i].start = merged[i - 1].end;

  // 9) Filtro de Baixo de Antecipação (Tail-Merge no contratempo antes da troca)
  // Se um trecho curto (< anticipationMaxSeconds) aparece entre dois acordes e é apenas o baixo do acorde anterior
  // ou um ataque isolado de baixo preparando o próximo acorde, ele é absorvido para evitar repetição/acorde fantasma.
  let finalEvents: ChordEvent[] = merged;
  if (fingerstyleMode && merged.length >= 3) {
    const clean: ChordEvent[] = [merged[0]];
    for (let i = 1; i < merged.length; i++) {
      const curr = merged[i];
      const prev = clean[clean.length - 1];
      const next = i + 1 < merged.length ? merged[i + 1] : null;
      const dur = curr.end - curr.start;

      const isShortPickup = dur > 0 && dur <= anticipationMaxSeconds;
      const isBassOnlyPickup = fingerOnsets.some(
        o => o.bassOnly && !o.isHarmonicAttack && Math.abs(o.time - curr.start) <= 0.14
      );
      const anticipatesNextRoot = next && next.root !== null && (curr.root === next.root || curr.bass === next.root);
      const echoesPrevRoot = prev.root !== null && curr.root === prev.root && curr.quality !== prev.quality;

      if (isShortPickup && next && (isBassOnlyPickup || echoesPrevRoot) && !anticipatesNextRoot) {
        prev.end = curr.end;
        prev.absorbedAnticipation = true;
      } else if (isShortPickup && next && isBassOnlyPickup && anticipatesNextRoot) {
        // O baixo antecipou o próximo acorde no contratempo: puxa o início do próximo acorde ou mantém limpo
        prev.end = curr.end;
        prev.absorbedAnticipation = true;
      } else {
        clean.push(curr);
      }
    }
    finalEvents = clean;
  }

  // 10) Colagem suave na batida mais próxima (se houver grade)
  if (useGrid && edges.length > 2) {
    for (let i = 1; i < finalEvents.length; i++) {
      const target = finalEvents[i].start;
      let best = edges[0];
      for (const e of edges) {
        if (Math.abs(e - target) < Math.abs(best - target)) best = e;
      }
      const prevStart = finalEvents[i - 1].start;
      const limit = (edges[Math.min(edges.length - 1, 2)] - edges[1]) * 0.55 || 0.45;
      if (Math.abs(best - target) <= Math.max(limit, 0.22) && best > prevStart + 1e-6) {
        finalEvents[i].start = best;
      }
    }
    for (let i = 0; i < finalEvents.length - 1; i++) {
      finalEvents[i].end = finalEvents[i + 1].start;
    }
    for (let i = finalEvents.length - 1; i >= 1; i--) {
      if (finalEvents[i].end - finalEvents[i].start < 1e-3) {
        finalEvents[i - 1].end = finalEvents[i].end;
        finalEvents.splice(i, 1);
      }
    }
  }

  return {
    events: finalEvents,
    key: { tonic: k.tonic, mode: k.mode, name: keyName, confidence: k.confidence },
    tuningCents: tuning * 100,
    duration,
    tempo,
    gridUsed: useGrid,
    bars: useGrid ? barTimes : undefined,
    beatsPerBar: bpb
  };
}

function QUALIDADES_BR(qIdx: number): string | undefined {
  return QUALITIES[qIdx]?.br;
}

// ---------- Utilitários ----------
export function toMono(channels: Float32Array[]): Float32Array {
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0].length);
  for (const ch of channels) {
    for (let i = 0; i < out.length; i++) out[i] += ch[i] / channels.length;
  }
  return out;
}

export function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return m + ':' + (s < 10 ? '0' : '') + s;
}

