import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assess, detect, offense, ruleKey } from '../../frontend/js/moderation.mjs';

const cfg = {
  ban_words: ['rouge', 'carton rouge', 'café', 'connard'], ban_count: 'phrase', ban_phonetic: true,
  strike_limit: 2, strike_window_s: 120, strike_action: 'disconnect', strike_mute_s: 30,
  repeat_limit: 1, repeat_window_s: 1800, repeat_action: 'mute', mute_seconds: 120,
};

test('une phrase ou chaque occurrence, sans doubler une expression', () => {
  const text = 'Carton rouge ! ROUGE, cafe, rougeâtre.';
  assert.deepEqual(detect(text, cfg), { matches: ['carton rouge', 'rouge', 'café'], count: 1 });
  assert.equal(detect(text, { ...cfg, ban_count: 'occurrence' }).count, 3);
  assert.equal(detect('connar', cfg).count, 1);
  assert.equal(detect('connar', { ...cfg, ban_phonetic: false }).count, 0);
  assert.equal(detect('carton-rouge', { ...cfg, ban_phonetic: false }).matches[0], 'carton rouge');
  assert.equal(detect('你好', { ...cfg, ban_words: ['你好'] }).count, 1);
});

test('par défaut, deux phrases puis déconnexion, récidive puis mute', () => {
  const first = assess(null, 1, 0, cfg);
  assert.equal(first.action, null);
  const second = assess(first.next, 1, 119999, cfg);
  assert.equal(second.action, 'disconnect');
  const third = assess(second.next, 1, 125000, cfg);
  assert.equal(third.action, 'mute');
  assert.equal(third.duration, 120);
  assert.equal(assess(first.next, 1, 120000, cfg).action, null);
  assert.equal(assess(second.next, 1, 119999 + 1800000, cfg).action, null);
});

test('seuils, durées et actions indépendants, une seule action par phrase', () => {
  const rules = { ...cfg, strike_action: 'mute', strike_limit: 3, repeat_limit: 2,
    repeat_window_s: 60, repeat_action: 'log' };
  const first = assess(null, 8, 0, rules);
  assert.equal(first.action, 'mute');
  assert.equal(first.duration, 30);
  const second = assess(first.next, 1, 30000, rules);
  assert.equal(second.action, null);
  assert.equal(second.total, 1);
  assert.equal(assess(second.next, 1, 59999, rules).action, 'log');
  const expired = assess(second.next, 1, 60000, rules);
  assert.equal(expired.total, 1);
  assert.equal(expired.repeat, false);
});

test('sans récidive, le premier seuil recommence à zéro', () => {
  const rules = { ...cfg, repeat_action: 'off', strike_action: 'log' };
  const first = assess(null, 2, 0, rules);
  assert.equal(first.action, 'log');
  const second = assess(first.next, 1, 10, rules);
  assert.equal(second.action, null);
  assert.equal(assess(second.next, 1, 20, rules).action, 'log');
});

test('seuls les changements de règles ou de salon invalident les compteurs', () => {
  assert.equal(ruleKey(cfg), ruleKey({ ...cfg, voice_volume: 0.6 }));
  for (const change of [{ ban_words: [] }, { repeat_limit: 4 }, { guild_id: '42' }, { moderation: false }, { moderate_jabs: true }]) {
    assert.notEqual(ruleKey(cfg), ruleKey({ ...cfg, ...change }));
  }
});

test('piques directes, indépendantes du jugement IA et réservées à Amadeus', () => {
  const rules = { ...cfg, moderate_jabs: true, moderate_insults: false, wake_words: ['Amadeus', 'Kurisu'] };
  for (const phrase of ['tes nul', 'Amadéus, t’es vraiment nulle !', 'Tu es bête ou quoi ?', 'Tu sers à rien, Kurisu', 'Mais tu comprends rien']) {
    assert.equal(offense(phrase, rules, true)?.count, 1, phrase);
    assert.equal(offense(phrase, rules, false), null);
    assert.equal(offense(phrase, { ...rules, moderate_jabs: false }, true), null);
  }
  for (const phrase of ['Tu es pas nulle', 'Amadeus, il est nul', '« tes nul »', 'Il a dit t’es nul', 'C’est nul', 'Je suis nul', 'Tu es nulle part', 'Tes lunettes']) {
    assert.equal(offense(phrase, rules, true), null, phrase);
  }
});

test('la liste prioritaire ne double pas la sanction pour une pique', () => {
  const rules = { ...cfg, moderate_jabs: true, ban_words: ['nul'], ban_count: 'occurrence' };
  const hit = offense('Amadeus, tes nul', rules, true);
  assert.equal(hit.count, 1);
  assert.match(hit.reason, /mot interdit/);
  assert.equal(offense('nul nul', rules, false).count, 2);
});
