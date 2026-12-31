// Violão dedilhado sintético: baixo no 1º tempo, fundamental/quinta alternando, cordas agudas arpejadas.
// As notas continuam soando ~1,2 s depois da troca (como um violão real), o que mistura acordes.
const { analyzeChords } = require('../build/engine.js');
const SR = 44100;
const IV = { '': [0,4,7], m: [0,3,7], 7: [0,4,7,10], m7: [0,3,7,10], maj7: [0,4,7,11] };
const PC = { C:0,Db:1,D:2,Eb:3,E:4,F:5,'F#':6,G:7,Ab:8,A:9,Bb:10,B:11 };
const parse = n => { const m = /^([A-G][#b]?)(.*)$/.exec(n); return { root: PC[m[1]], suffix: m[2] }; };
let seed = 777; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) - 0.5;

function picked(chords, beat, { ring = 1.2, noise = 0.02, bassFifth = true, weakFund = 0 } = {}) {
  const per = 4 * beat, n = Math.round((chords.length * per + ring + 0.5) * SR);
  const out = new Float32Array(n);
  const add = (midi, t0, amp, decay) => {
    const f = 440 * Math.pow(2, (midi - 69) / 12), i0 = Math.round(t0 * SR), len = Math.round((per + ring) * SR);
    for (let i = 0; i < len && i0 + i < n; i++) {
      const t = i / SR, env = Math.min(1, t / 0.004) * Math.exp(-t * decay);
      let v = 0; for (let h = 1; h <= 7; h++) if (f * h < SR / 2.2) v += (h === 1 && f < 125 ? 1 - weakFund : 1) * Math.sin(2 * Math.PI * f * h * t) / Math.pow(h, 1.3);
      out[i0 + i] += v * env * amp;
    }
  };
  chords.forEach((name, idx) => {
    const { root, suffix } = parse(name), t0 = idx * per, tones = IV[suffix];
    const up = k => 52 + ((root + tones[k % tones.length] - 4 + 120) % 12) + (k >= tones.length ? 12 : 0);
    add(36 + root, t0, 0.55, 1.4);                                   // baixo no 1º tempo
    add(up(0), t0 + beat * 0.5, 0.25, 1.6); add(up(1), t0 + beat, 0.25, 1.6); add(up(2), t0 + beat * 1.5, 0.25, 1.6);
    if (bassFifth) add(36 + (root + 7) % 12 + 12, t0 + beat * 2, 0.4, 1.8); // quinta no baixo no 3º tempo (alternado)
    else add(36 + root + 12, t0 + beat * 2, 0.4, 1.8);
    add(up(3), t0 + beat * 2.5, 0.25, 1.6); add(up(1), t0 + beat * 3, 0.25, 1.6); add(up(2), t0 + beat * 3.5, 0.25, 1.6);
  });
  for (let i = 0; i < n; i++) out[i] += noise * rnd();
  return { audio: out, per };
}

function evaluate(label, chords, beat, analysis = {}, opts = {}) {
  const { audio, per } = picked(chords, beat, opts);
  const res = analyzeChords(audio, SR, analysis);
  const at = t => { const e = res.events.find(x => t >= x.start && t < x.end); return e ? e.name : '?'; };
  let ok = 0, tot = 0, wrongSlash = 0;
  chords.forEach((c, i) => { for (let t = i * per + 0.45; t < (i + 1) * per - 0.1; t += 0.1) { tot++; const got = at(t); if (got === c) ok++; else if (got.split('/')[0] === c) wrongSlash++; } });
  const short = res.events.filter(e => e.end - e.start < 0.4).length;
  const acc = ok / tot;
  console.log(`${acc >= 0.9 && short === 0 ? 'OK  ' : 'FALHA'} ${label}: ${(acc * 100).toFixed(0)}%  inversões falsas=${wrongSlash}/${tot}  trechos<0,4s=${short}  total=${res.events.length}/${chords.length}`);
  console.log('      obtido:', res.events.map(e => e.name).join(' '));
  return acc >= 0.9 && short === 0;
}

let pass = true;
pass &= evaluate('dedilhado G D Em C', ['G','D','Em','C','G','D','Em','C'], 0.6);
pass &= evaluate('dedilhado Am F C E', ['Am','F','C','E','Am','F','C','E'], 0.6);
pass &= evaluate('dedilhado, quinta em cima (E B...)', ['E','A','B7','E','E','A','B7','E'], 0.55);
pass &= evaluate('dedilhado, baixo só fundamental', ['G','D','Em','C','G','D','Em','C'], 0.6, {}, { bassFifth: false });
pass &= evaluate('dedilhado lento, ressonância longa', ['C','G','Am','F','C','G','Am','F'], 0.8, {}, { ring: 2.0 });
pass &= evaluate('fundamental do baixo fraca (-85%)', ['G','D','Em','C','G','D','Em','C'], 0.6, {}, { weakFund: 0.85 });
pass &= evaluate('fundamental fraca + baixo só raiz', ['Am','F','C','E','Am','F','C','E'], 0.6, {}, { weakFund: 0.9, bassFifth: false });
console.log(pass ? '\nDEDILHADO OK' : '\nDEDILHADO COM PROBLEMAS');
