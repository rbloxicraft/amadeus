/* Même détection et même compteur dans le salon et dans le simulateur local. */
const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ');
/* forme « au son » d'un mot (français) : Whisper écrit les noms japonais comme il les
   entend (« Makise » → « ma qui c'est », « Maquisez » ; « Kurisu » → « Kourissou »,
   « Curry sous ») */
function phon(w) {
  let s = w.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');   // accents (NFD) et le reste retirés
  if (s.length > 3) s = s.replace(/(est|ez|er|et|ait|ais|ai)$/, 'e');   // « mer » reste « mer »
  s = s.replace(/([^s])s$/, '$1').replace(/x$/, '');
  return s.replace(/ch(?=r)/g, 'k').replace(/qu/g, 'k').replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k')
    .replace(/ou/g, 'u').replace(/z/g, 's').replace(/y/g, 'i').replace(/h/g, '').replace(/(.)\1+/g, '$1')
    .replace(/(.)[dt]$/, '$1').replace(/([^aeiou])e$/, '$1');   // d, t, e muets en fin de mot
}
/* mots entiers « au son », apostrophes collées (« c'est » = un mot, comme à l'oral) */
function phonWords(text) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/['’]/g, '')
    .split(/[^a-z0-9]+/).filter(Boolean).map(phon);
}
/* 1 à 3 mots consécutifs qui, à l'oreille, font exactement p */
function soundsLike(words, p) {
  for (let i = 0; i < words.length; i++) {
    let acc = '';
    for (let j = i; j < Math.min(words.length, i + 3); j++) { acc += words[j]; if (acc === p) return true; }
  }
  return false;
}
export { norm, phonWords, soundsLike };

// Garder les limites des mots, y compris les mots non latins. Une expression
// longue prime sur ses composants et une variante sonore ne compte qu'une fois.
const tokens = (s) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
  .match(/[\p{L}\p{N}]+/gu) || [];

export function detect(text, cfg) {
  const entries = cfg.ban_words.map(word => {
    const parts = tokens(word);
    return { word, parts, sound: parts.map(phon).join('') };
  }).filter(e => e.parts.length);
  const words = tokens(text);
  const sounds = words.map(phon);
  const matches = [];
  for (let i = 0; i < words.length;) {
    let size = 0, match;
    for (const { word, parts, sound } of entries) {
      if (parts.length > size && parts.every((w, j) => w === words[i + j])) {
        size = parts.length;
        match = word;
      }
      if (!cfg.ban_phonetic || sound.length < 3) continue;
      let heard = '';
      for (let j = i; j < Math.min(i + 3, words.length) && sounds[j]; j++) {
        heard += sounds[j];
        if (heard === sound && j - i + 1 > size) {
          size = j - i + 1;
          match = word;
        }
      }
    }
    if (size) matches.push(match);
    i += size || 1;
  }
  return { matches, count: cfg.ban_count === 'occurrence' ? matches.length : Math.min(1, matches.length) };
}

// Une pique doit viser directement Amadeus. Garder la phrase entière pour
// écarter les citations, négations et commentaires sur une autre personne.
const jabPatterns = [
  /^(?:t es|tes|tu es) (?:nul|nulle|nuls|nulles|bete|debile|idiot|idiote|lent|lente|inutile|mauvais|mauvaise|ridicule|a la ramasse|a cote de la plaque)$/,
  /^tu (?:ne )?sers (?:strictement |vraiment )?a rien$/,
  /^tu (?:ne )?comprends? (?:jamais )?rien$/,
  /^(?:quelle |quel )?(?:nul|nulle|idiot|idiote)$/,
];

function directJab(text, names) {
  if (/[«»“”"]/.test(text)) return false;
  let phrase = tokens(text).join(' ');
  for (const name of names.map(n => tokens(n).join(' ')).filter(Boolean).sort((a, b) => b.length - a.length)) {
    if (phrase.startsWith(name + ' ')) phrase = phrase.slice(name.length + 1);
    if (phrase.endsWith(' ' + name)) phrase = phrase.slice(0, -name.length - 1);
  }
  phrase = phrase.replace(/^(?:(?:mais|franchement|serieux|oh|bah|ben|toi) )+/, '')
    .replace(/ (?:toi|la|ou quoi|quoi|quand meme)$/, '')
    .replace(/^(t es|tes|tu es) (?:(?:vraiment|trop|tellement|super|tres|un peu|completement|totalement|si|bien) )+/, '$1 ');
  return jabPatterns.some(pattern => pattern.test(phrase));
}

export function offense(text, cfg, addressed) {
  const { count, matches } = detect(text, cfg);
  if (count) return { count, reason: 'mot interdit (' + [...new Set(matches)].join(', ') + ')' };
  if (addressed && cfg.moderate_jabs && directJab(text, cfg.wake_words || [])) {
    return { count: 1, reason: 'pique envers Amadeus' };
  }
  return null;
}

export function ruleKey(cfg) {
  return JSON.stringify([cfg.guild_id, cfg.voice_channel_id, cfg.moderation, cfg.moderate_insults, cfg.moderate_jabs,
    cfg.ban_words, cfg.ban_count, cfg.ban_phonetic, cfg.strike_limit, cfg.strike_window_s,
    cfg.strike_action, cfg.strike_mute_s, cfg.repeat_limit, cfg.repeat_window_s,
    cfg.repeat_action, cfg.mute_seconds]);
}

// Un seul palier par phrase, même si plusieurs occurrences franchissent le seuil.
// L'appelant ne valide le nouveau compteur qu'après le succès de l'action.
export function assess(previous, count, now, cfg) {
  const repeat = cfg.repeat_action !== 'off' && previous?.actedAt != null
    && now - previous.actedAt < cfg.repeat_window_s * 1000;
  const limit = repeat ? cfg.repeat_limit : cfg.strike_limit;
  const times = repeat ? [...previous.times] : (previous?.times || [])
    .filter(t => previous.actedAt == null && now - t < cfg.strike_window_s * 1000);
  const total = times.length + count;
  const action = total >= limit ? (repeat ? cfg.repeat_action : cfg.strike_action) : null;
  const next = action ? { times: [], actedAt: now }
    : { times: times.concat(Array(count).fill(now)), actedAt: repeat ? previous.actedAt : null };
  return { next, total, limit, action, repeat, duration: repeat ? cfg.mute_seconds : cfg.strike_mute_s };
}
