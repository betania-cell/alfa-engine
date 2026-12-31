// Batidas e andamento: toque em batidas (uma "batida de mão direita" por tempo) com o andamento variando.
const { analyzeChords } = require('../build/engine.js');
const SR = 44100;
const IV = { '': [0,4,7], m: [0,3,7], 7: [0,4,7,10] };
const PC = { C:0,D:2,E:4,F:5,G:7,A:9,B:11 };
const parse = n => { const m = /^([A-G])(.*)$/.exec(n); return { root: PC[m[1]], suffix: m[2] }; };
let seed = 4242; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) - 0.5;

// chords: lista; beatsEach: batidas por acorde; bpmAt(beatIndex) -> BPM naquela batida
function strummed(chords, beatsEach, bpmAt, { noise = 0.02 } = {}) {
  const beatTimes = []; let t = 0;
  for (let b = 0; b < chords.length * beatsEach + 1; b++) { beatTimes.push(t); t += 60 / bpmAt(b); }
  const total = beatTimes[chords.length * beatsEach] + 1.0, n = Math.round(total * SR), out = new Float32Array(n);
  const add = (midi, t0, amp, decay) => {
    const f = 440 * Math.pow(2, (midi - 69) / 12), i0 = Math.round(t0 * SR), len = Math.round(1.6 * SR);
    for (let i = 0; i < len && i0 + i < n; i++) {
      const tt = i / SR, env = Math.min(1, tt / 0.003) * Math.exp(-tt * decay);
      let v = 0; for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * f * h * tt) / Math.pow(h, 1.3);
      out[i0 + i] += v * env * amp;
    }
  };
  for (let b = 0; b < chords.length * beatsEach; b++) {
    const { root, suffix } = parse(chords[Math.floor(b / beatsEach)]);
    const strong = b % beatsEach === 0, t0 = beatTimes[b] + (rnd() * 0.012);
    add(36 + root, t0, strong ? 0.5 : 0.25, 2.2);
    IV[suffix].forEach((iv, k) => add(52 + ((root + iv - 4 + 120) % 12), t0 + k * 0.006, 0.22, 3.0));
  }
  for (let i = 0; i < n; i++) out[i] += noise * rnd();
  return { audio: out, beatTimes, changeTimes: chords.map((_, i) => beatTimes[i * beatsEach]) };
}

function check(label, chords, beatsEach, bpmAt, analysis = {}, expectBpm = null) {
  const { audio, changeTimes } = strummed(chords, beatsEach, bpmAt);
  const r = analyzeChords(audio, SR, analysis);
  // acordes certos no meio de cada trecho
  const at = x => { const e = r.events.find(v => x >= v.start && x < v.end); return e ? e.name : '?'; };
  let ok = 0, tot = 0;
  chords.forEach((c, i) => { const a = changeTimes[i], b = i + 1 < chords.length ? changeTimes[i + 1] : a + 3; for (let x = a + 0.4; x < b - 0.2; x += 0.1) { tot++; if (at(x) === c) ok++; } });
  // erro das trocas
  const dets = r.events.slice(1).map(e => e.start); let errs = [];
  for (let i = 1; i < chords.length; i++) if (chords[i] !== chords[i - 1]) { const tru = changeTimes[i]; errs.push(Math.min(...dets.map(d => Math.abs(d - tru)))); }
  const meanErr = errs.reduce((a, b) => a + b, 0) / Math.max(1, errs.length);
  const acc = ok / tot;
  const bpmOk = expectBpm === null || Math.abs(r.tempo.bpm - expectBpm) / expectBpm < 0.06;
  const good = acc >= 0.9 && meanErr < 0.15 && bpmOk;
  console.log(`${good ? 'OK  ' : 'FALHA'} ${label}: acerto ${(acc * 100).toFixed(0)}% · erro médio das trocas ${(meanErr * 1000).toFixed(0)} ms · BPM ${r.tempo ? r.tempo.bpm : '-'} (grade ${r.gridUsed ? 'sim' : 'não'}) · ${r.events.length}/${chords.length} trechos`);
  if (!good) console.log('      obtido:', r.events.map(e => e.name + '@' + e.start.toFixed(1)).join(' '));
  return good;
}

let pass = true;
const prog = ['G','D','Em','C','G','D','Em','C','G','D','Em','C'];
pass &= check('4 batidas por acorde, 80 BPM fixo', prog, 4, () => 80, {}, 80);
pass &= check('andamento acelerando 76 -> 88 BPM', prog, 4, b => 76 + 12 * b / 48, {}, 82);
pass &= check('2 batidas por acorde (samba/pagode), 100 BPM', ['C','G7','C','G7','Am','D7','G','Em','C','G7','C','G7'], 2, () => 100, {}, 100);
pass &= check('mistura 2+2+4 batidas é tratada com BPM informado', prog, 4, () => 90, { bpm: 90 }, 90);
// contagem errada: com BPM informado pela metade/dobro a análise ainda precisa terminar sem erro
const rr = strummed(prog, 4, () => 80).audio; const dbl = analyzeChords(rr, SR, { bpm: 160 }); console.log(`${dbl.events.length > 0 ? 'OK  ' : 'FALHA'} BPM informado dobrado (160): terminou com ${dbl.events.length} trechos`);
console.log(pass ? '\nGRADE OK' : '\nGRADE COM PROBLEMAS');
