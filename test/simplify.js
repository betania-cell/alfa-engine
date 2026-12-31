const { simplify, simplifyText, newChords } = require('../build/simplify.js');
let ok = 0, bad = 0;
const eq = (n, a, b) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x === y) ok++; else { bad++; console.log('FALHA', n, '\n  obtido  ', x, '\n  esperado', y); } };
const FULL = ('E A E G#7 C#m7 B7sus4 B7  E F#m7 G#m7 A E A B7sus4 B7  E F#m7 G#m7 A E A B7sus4 B7  ' +
  'A B/A G#m7 C#m7 F#m7 B7 E Bm7 E7  A B/A G#m7 C#m7 Cmaj7 B7 E').split(/\s+/);
const SIMPL = ('E A E G#7 C#m B7sus4 B7  E F#m G#m A E A B7sus4 B7  E F#m G#m A E A B7sus4 B7  ' +
  'A B/A G#m C#m F#m B7 E E7 A B/A G#m C#m Cmaj7 B7 E').split(/\s+/);
const res = (l, o) => simplify(FULL, Object.assign({ level: l }, o)).filter(i => i.result !== null).map(i => i.result);
eq('mediano = cifra simplificada da professora', res('mediano'), SIMPL);
eq('completo não muda', res('completo'), FULL);
const ini = res('iniciante');
eq('iniciante sem 7M/7-4/baixo', ini.some(c => /maj7|7M|sus4|\/[A-G]/.test(c)), false);
eq('iniciante mantém 7 dominante', ini.includes('G#7') && ini.includes('B7') && ini.includes('E7'), true);
eq('Bm7 de passagem só some no padrão E Bm7 E7', simplify(['A', 'Bm7', 'E7'], { level: 'mediano' }).map(i => i.result), ['A', 'Bm', 'E7']);
eq('ii–V verdadeiro preservado (F#m7 B7)', simplify(['E', 'F#m7', 'B7'], { level: 'mediano' }).map(i => i.result), ['E', 'F#m', 'B7']);
eq('override do aluno', simplify(['C7M', 'G'], { level: 'completo', overrides: { C7M: 'C' } }).map(i => i.result), ['C', 'G']);
eq('regras editadas', simplify(['Am7', 'Cmaj7'], { rules: ['7M-para-maior'] }).map(i => i.result), ['Am7', 'C']);
eq('colapsa repetido', simplify(['B7', 'B7/A'], { level: 'iniciante' }).map(i => i.result), ['B7', null]);
eq('texto', simplifyText('[E]Lá [Bm7]lá [E7]lá [F#m7]x', { level: 'mediano' }), '[E]Lá lá [E7]lá [F#m]x');
eq('acordes novos', newChords(['C', 'G', 'Am', 'G', 'E7'], ['C', 'G']), ['Am', 'E7']);
eq('nome estranho preservado', simplify(['N.C.', 'C'], { level: 'iniciante' }).map(i => i.result), ['N.C.', 'C']);
console.log('simplificação: ' + ok + '/' + (ok + bad)); process.exit(bad ? 1 : 0);
