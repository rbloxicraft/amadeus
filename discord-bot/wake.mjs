import { norm, phonWords, soundsLike } from '../frontend/js/moderation.mjs';

function calls(text, wakeWords) {
  const phrase = norm(text).trim();
  const tokens = phrase.split(/ +/);
  const words = phonWords(text);
  return wakeWords.some((w) => {
    const n = norm(w).trim();
    if (!n) return false;
    if ((' ' + phrase + ' ').includes(' ' + n + ' ') || soundsLike(tokens, n.replace(/ /g, ''))) return true;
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

const clean = text => norm(text).trim();
const intro = /^(?:(?:eh|hey|he|oh|salut|coucou|bonjour|bon|bah|dis moi|dis|au fait|sinon|et toi|et|mais|non|oui|ouais|attends) )+/;
const aside = /\b(?:pas a toi|pas pour toi|pas toi amadeus|je (?:ne )?te (?:parle|parlais) pas|je (?:ne )?(?:parle|parlais) pas a toi|c est pas a toi que je parle|i wasn t talking to you)\b/;
const group = /^(?:les gars|les mecs|les filles|tout le monde|la team|vous|quelqu un|a votre avis|les amis)\b/;

// Les surnoms « Max = Maxime_42 » désignent une personne. Les autres mots
// configurés pour Whisper (jeux, lieux, etc.) ne sont pas des interlocuteurs.
export function otherNames(people, speaker, hints) {
  const others = new Set(), self = new Set();
  for (const { id, names } of people) {
    for (const name of names.filter(Boolean)) {
      const target = id === speaker ? self : others;
      const full = clean(name.replace(/\(.*?\)|\[.*?\]/g, ' '));
      if (full.length < 2) continue;
      target.add(full);
      const short = full.split(' ')[0].replace(/\d+$/, '');
      if (short.length >= 3 && !/^(?:les|the|une|mon|toi|moi|qui|pas)$/.test(short)) target.add(short);
    }
  }
  for (const hint of hints || []) {
    const [alias, target] = hint.split('=').map(clean);
    if (target && alias.length >= 2 && !self.has(target)) others.add(alias);
  }
  return [...others].filter(n => !self.has(n));
}

// La liste des surnoms n'indique pas qui est connecté. En cas de piste
// inconnue ou de liste incomplète, conserver les précautions du groupe.
export function audience(people, speaker, hints) {
  const solo = people.length === 1 && people[0].id === speaker;
  return { solo, others: solo ? [] : otherNames(people, speaker, hints) };
}

function redirected(text, names, others, called, solo) {
  const phrase = clean(text);
  const start = phrase.replace(intro, '');
  if (aside.test(phrase)) return 'dismissed';
  if (solo) return '';
  if (/^(?:tu sais si |est ce qu |tu crois qu |t as vu )?elle (?:nous |vous |m |t |l )?(?:entend|ecoute|comprend|repond|a dit|a repondu|va repondre)\b/.test(start)) return 'mention';
  const aliases = names.map(clean).filter(Boolean);
  for (const name of aliases) {
    if (start.startsWith(name + ' ')) {
      const rest = start.slice(name.length + 1);
      // « Amadeus elle a dit quoi ? » et « Amadeus, tu en penses quoi de Max ? »
      return /^(?:elle (?:a dit|a repondu|dit|repond|parle|comprend|entend|est en train)|a dit|a repondu|vient de|est en train de)\b/.test(rest) ? 'mention' : '';
    }
  }
  for (const name of others) {
    if (aliases.includes(name)) continue;
    if (start === name || start.startsWith(name + ' ')) return 'other';
    if (start === 'je parle a ' + name || start === 'je parlais a ' + name) return 'other';
    if (phrase.endsWith(' ' + name)) {
      const before = phrase.slice(0, -name.length - 1);
      // « Tu en penses quoi de Max ? » parle de Max, « Tu viens Max ? » lui parle.
      if (!/\b(?:a|de|du|avec|pour|sur|chez|sans|par|comme|que|et|connais|vu|voir|appeler|aimes|est|c est|penses de)$/.test(before)) return 'other';
    }
    if ((' ' + phrase + ' ').includes(' ' + name + ' tu ')) return 'other';
  }
  if (called) {
    for (const name of aliases) {
      const pos = (' ' + phrase + ' ').indexOf(' ' + name + ' ');
      if (pos < 0) continue;
      const before = phrase.slice(0, pos).trim();
      if (/\b(?:a|de|d|avec|sur|pour|que|qu|ecoute|dit|parle a|appelle|connais|entendu)$/.test(before)) return 'mention';
    }
  } else if (group.test(start)) return 'group';
  return '';
}

export class WakeCalls {
  waiting = new Map();

  hear(id, text, start, end, settings, { others = [], solo = false } = {}) {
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
    const away = redirected(text, names, others, named, solo);
    if (away) return { wait: false, named: false, continuation: false, away };
    return { wait: false, named: named || start <= until, continuation: !named && start <= until };
  }

  clear() { this.waiting.clear(); }
}
