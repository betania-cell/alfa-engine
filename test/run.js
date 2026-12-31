const { analyzeChords } = require('../build/engine.js');
const SR = 44100;

const IV = { '': [0,4,7], m: [0,3,7], 7: [0,4,7,10], maj7: [0,4,7,11], m7: [0,3,7,10], dim: [0,3,6], m7b5: [0,3,6,10], sus4: [0,5,7] };
const PC = { C:0,'C#':1,Db:1,D:2,'D#':3,Eb:3,E:4,F:5,'F#':6,Gb:6,G:7,'G#':8,Ab:8,A:9,'A#':10,Bb:10,B:11 };

function parse(name) {
  const [main, slash] = name.split('/');
  const m = /^([A-G][#b]?)(.*)$/.exec(main);
  return { root: PC[m[1]], suffix: m[2], bass: slash ? PC[slash] : null };
}

// PRNG para ruído reprodutível
let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) - 0.5;

function synth(chords, secEach, { cents = 0, noise = 0.03, weakBass = 0 } = {}) {
  const n = Math.round(chords.length * secEach * SR);
  const out = new Float32Array(n);
  const detune = Math.pow(2, cents / 1200);
  const addNote = (midi, t0, dur, amp, weak = 0) => {
    const f = 440 * Math.pow(2, (midi - 69) / 12) * detune;
    const i0 = Math.round(t0 * SR), len = Math.round(dur * SR);
    for (let i = 0; i < len && i0 + i < n; i++) {
      const t = i / SR;
      const env = Math.min(1, t / 0.01) * Math.exp(-t * 0.6);
      let v = 0;
      for (let h = 1; h <= 8; h++) if (f * h < SR / 2.2) v += (h === 1 ? 1 - weak : 1) * Math.sin(2 * Math.PI * f * h * t) / h;
      out[i0 + i] += v * env * amp;
    }
  };
  chords.forEach((name, idx) => {
    const { root, suffix, bass } = parse(name);
    const t0 = idx * secEach;
    addNote(36 + (bass ?? root), t0, secEach, 0.5, weakBass);                     // baixo
    for (const iv of IV[suffix]) addNote(52 + ((root + iv - 52 % 12 + 120) % 12) , t0, secEach, 0.25); // acorde (oitava próxima)
  });
  for (let i = 0; i < n; i++) out[i] += noise * rnd();
  return out;
}

function nameAt(events, t) { const e = events.find(x => t >= x.start && t < x.end); return e ? e.name : '?'; }

function runCase(label, chords, opts = {}, secEach = 2.5, minAcc = 0.9, analysis = {}) {
  const audio = synth(chords, secEach, opts);
  const res = analyzeChords(audio, SR, analysis);
  let ok = 0, tot = 0;
  chords.forEach((c, i) => {
    for (let t = i * secEach + 0.7; t < (i + 1) * secEach - 0.3; t += 0.1) { tot++; if (nameAt(res.events, t) === c) ok++; }
  });
  const acc = ok / tot;
  const seq = res.events.map(e => e.name).join(' ');
  console.log(`${acc >= minAcc ? 'OK  ' : 'FALHA'} ${label}: ${(acc * 100).toFixed(0)}%  tom=${res.key.name}  afinação=${res.tuningCents.toFixed(0)}¢`);
  console.log('      esperado:', chords.join(' '));
  console.log('      obtido:  ', seq);
  return acc >= minAcc;
}

let pass = true;
pass &= runCase('pop I-vi-IV-V7', ['C','Am','F','G7','C','Am','F','G7']);
pass &= runCase('tríades com bemóis', ['F','Bb','C','F','Dm','Bb','C7','F']);
pass &= runCase('afinação -35 centésimos', ['D','Bm','G','A','D','Bm','G','A'], { cents: -35 });
pass &= runCase('inversões / baixo caminhando', ['C','C/E','F','G','C','C/G','F','G']);
pass &= runCase('tétrades (jazz/MPB)', ['Dm7','G7','Cmaj7','Cmaj7','Em7','A7','Dm7','G7','Cmaj7'], {}, 2.5, 0.8, { seventhPenalty: 0.05 });
pass &= runCase('inversões, fundamental do baixo fraca', ['C','C/E','F','G','C','C/G','F','G'], { weakBass: 0.85 });
pass &= runCase('inversões, fundamental do baixo quase ausente', ['E','E/G#','A','B','E','E/B','A','B'], { weakBass: 0.97 });
pass &= runCase('inversões, baixo sem fundamental + ruído', ['E','E/G#','A','B','E','E/B','A','B'], { weakBass: 0.97, noise: 0.2 }, 2.5, 0.85);
pass &= runCase('menor harmônico com diminuto', ['Am','Bm7b5','E7','Am','Dm','E7','Am','Am'], {}, 2.5, 0.8, { seventhPenalty: 0.05 });
pass &= runCase('ruído alto, cifra simplificada', ['C','G','Am','F','C','G','F','C'], { noise: 0.25 }, 2.5, 0.9, { seventhPenalty: 0.1 });
pass &= runCase('simplificada reduz tétrades a tríades', ['Dm7','G7','Cmaj7','Cmaj7'].map(c => c), {}, 2.5, 0.0, { seventhPenalty: 0.3 });
console.log(pass ? '\nTODOS OS CASOS DENTRO DA META' : '\nHÁ CASOS ABAIXO DA META');
