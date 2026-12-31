// Alfa — simplificação de cifras por nível, com regras editáveis. Não mexe no motor de áudio.
// Só renomeia ou remove acordes; nunca troca o desenho do acorde no braço.

export interface Parsed { root: string; suffix: string; bass: string | null }

const NOTE_NUM: Record<string, number> = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};

// sufixo pode ter "/4" (7/4); o baixo só é nota (B/A)
export function parseChord(name: string): Parsed | null {
  const m = /^([A-G][#b]?)([^/]*(?:\/\d)?)(?:\/([A-G][#b]?))?$/.exec(name);
  return m ? { root: m[1], suffix: m[2], bass: m[3] ?? null } : null;
}
const text = (p: Parsed) => p.root + p.suffix + (p.bass ? '/' + p.bass : '');
const semis = (p: Parsed) => NOTE_NUM[p.root];

const isMinor7 = (s: string) => s === 'm7';
const isMaj7 = (s: string) => /^(maj7|7M|M7|maj9|7M\(9\))$/.test(s);
const isDom = (s: string) => s === '7';
const isSus7 = (s: string) => s === '7/4' || s === '7sus4' || s === '7sus';
const isHalfDim = (s: string) => s === 'm7b5' || s === 'm7(b5)' || s === 'ø';

export interface Rule {
  id: string;
  label: string;
  // devolve o novo sufixo/baixo para o acorde i, ou 'remove', ou null (não se aplica)
  apply(seq: Parsed[], i: number): { suffix?: string; bass?: null } | 'remove' | null;
}

export const RULES: Rule[] = [
  {
    id: 'ii-passageiro',
    label: 'Tirar o ii passageiro (ex.: E Bm7 E7 → E E7)',
    apply(seq, i) {
      const p = seq[i - 1], c = seq[i], n = seq[i + 1];
      if (!p || !n || !(c.suffix === 'm' || isMinor7(c.suffix))) return null;
      if (!isDom(n.suffix) || semis(p) !== semis(n)) return null;
      return (semis(c) - semis(p) + 12) % 12 === 7 ? 'remove' : null;
    },
  },
  { id: 'm7-para-m', label: 'm7 vira m (F#m7 → F#m)', apply: (s, i) => (isMinor7(s[i].suffix) ? { suffix: 'm' } : null) },
  { id: '7M-para-maior', label: '7M vira maior (C7M → C)', apply: (s, i) => (isMaj7(s[i].suffix) ? { suffix: '' } : null) },
  { id: '7/4-para-7', label: '7/4 vira 7 (B7/4 → B7)', apply: (s, i) => (isSus7(s[i].suffix) ? { suffix: '7' } : null) },
  { id: 'm7b5-para-m', label: 'm7(b5) vira m', apply: (s, i) => (isHalfDim(s[i].suffix) ? { suffix: 'm' } : null) },
  { id: 'sem-baixo', label: 'Tirar baixo invertido (B/A → B)', apply: (s, i) => (s[i].bass ? { bass: null } : null) },
];

// iniciante ⊃ mediano ⊃ completo. As regras de "mediano" são as duas que a professora usa na prática.
export const LEVELS: Record<string, string[]> = {
  completo: [],
  mediano: ['ii-passageiro', 'm7-para-m'],
  iniciante: ['ii-passageiro', 'm7-para-m', '7M-para-maior', '7/4-para-7', 'm7b5-para-m', 'sem-baixo'],
};

export interface Item { original: string; result: string | null; why?: string }

export interface SimplifyOptions {
  level?: keyof typeof LEVELS | string;
  rules?: string[];                    // sobrepõe o nível (tabela editável)
  overrides?: Record<string, string>;  // "sempre para este aluno": acorde original -> novo ('' remove)
}

export function simplify(chords: string[], opts: SimplifyOptions = {}): Item[] {
  const ids = new Set(opts.rules ?? LEVELS[opts.level ?? 'completo'] ?? []);
  const rules = RULES.filter((r) => ids.has(r.id));
  const overrides = opts.overrides ?? {};
  const parsed = chords.map(parseChord);
  const seq = parsed.map((p) => p ?? { root: '?', suffix: '', bass: null });
  const out: Item[] = [];
  for (let i = 0; i < chords.length; i++) {
    const orig = chords[i];
    if (orig in overrides) { out.push({ original: orig, result: overrides[orig] === '' ? null : overrides[orig], why: 'regra do aluno' }); continue; }
    if (!parsed[i]) { out.push({ original: orig, result: orig }); continue; }
    let cur: Parsed = { ...parsed[i]! };
    let removed = false, why = '';
    for (const r of rules) {
      const res = r.apply(seq.map((x, k) => (k === i ? cur : x)), i);
      if (res === 'remove') { removed = true; why = r.id; break; }
      if (res) { cur = { ...cur, ...res }; why = why || r.id; }
    }
    out.push({ original: orig, result: removed ? null : text(cur), why: why || undefined });
  }
  // dois iguais seguidos viram um só
  let last: string | null = null;
  for (const it of out) {
    if (it.result !== null && it.result === last) { it.result = null; it.why = 'repetido'; }
    else if (it.result !== null) last = it.result;
  }
  return out;
}

// Texto ChordPro: troca cada [acorde]; os removidos somem (e um colchete vazio não sobra).
export function simplifyText(src: string, opts: SimplifyOptions = {}): string {
  const names: string[] = [];
  src.replace(/\[([^\]]+)\]/g, (m, n: string) => { names.push(n); return m; });
  const items = simplify(names, opts);
  let k = 0;
  return src.replace(/\[([^\]]+)\]/g, (m, n: string) => {
    const it = items[k++];
    if (!it) return m;
    return it.result === null ? '' : '[' + it.result + ']';
  });
}

// "Acordes novos nesta música": o que ainda não está no perfil do aluno.
export function newChords(chords: string[], known: string[]): string[] {
  const k = new Set(known);
  const seen: string[] = [];
  for (const c of chords) if (!k.has(c) && !seen.includes(c)) seen.push(c);
  return seen;
}
