import { norm, phonWords, soundsLike } from '../frontend/js/moderation.mjs';

function calls(text, wakeWords) {
  const t = norm(text);
  const compact = t.replace(/ /g, '');
  const words = phonWords(text);
  return wakeWords.some((w) => {
    const n = norm(w).trim();
    if (!n) return false;
    if (t.includes(n) || compact.includes(n.replace(/ /g, ''))) return true;
    const p = phonWords(n).join('');
    return p.length >= 5 && soundsLike(words, p);
  });
}
// Accepte aussi les noms répétés et les transcriptions en plusieurs mots.
function onlyNames(text, names) {
  if (/[^\x00-\x7f]/u.test(text.normalize('NFD').replace(/[\p{M}\p{P}\p{S}\s]/gu, ''))) return false;
  const tokens = norm(text).trim().split(/ +/);
  const aliases = names.map(name => norm(name).replaceAll(' ', '')).filter(Boolean);
  const sounds = new Set(names.map(name => phonWords(name).join('')).filter(s => s.length >= 5));
  const reached = new Set([0]);
  for (const i of reached) {
    let candidate = '';
    for (let j = i; j < tokens.length; j++) {
      candidate += tokens[j];
      if (aliases.includes(candidate) || (j - i < 3 && !/\d/.test(candidate)
        && sounds.has(phonWords(tokens.slice(i, j + 1).join(' ')).join('')))) {
        reached.add(j + 1);
      }
    }
  }
  return reached.has(tokens.length);
}

export class WakeCalls {
  waiting = new Map();

  hear(id, text, start, end, settings) {
    const { wake_words: names, wake_wait_seconds: wait = 10 } = settings;
    const named = calls(text, names);
    const until = this.waiting.get(id);
    this.waiting.delete(id);
    if (named && onlyNames(text, names)) {
      // Ne jamais attribuer l'appel à un autre flux non identifié.
      if (id && !['ssrc:null', 'ssrc:undefined'].includes(id)) {
        this.waiting.set(id, end + wait * 1000);
      }
      return { wait: true, named: false };
    }
    return { wait: false, named: named || start <= until, continuation: start <= until };
  }

  clear() { this.waiting.clear(); }
}
