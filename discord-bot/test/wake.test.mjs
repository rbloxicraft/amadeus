import assert from 'node:assert/strict';
import { test } from 'node:test';
import { audience, otherNames, WakeCalls } from '../wake.mjs';

const settings = { wake_words: ['Amadeus', 'Kurisu', 'Makise', 'mon assistante'], wake_wait_seconds: 10 };

test('nom seul silencieux, même répété ou découpé par Whisper', () => {
  for (const phrase of ['Amadéus ?', 'Amadeus, AMADEUS !', 'Kourissou...', 'Ama Deus', 'Makise Kurisu', 'Mon assistante !']) {
    const wake = new WakeCalls();
    assert.equal(wake.hear('alice', phrase, 0, 1000, settings).wait, true, phrase);
    assert.equal(wake.hear('bob', 'Salut', 1800, 2200, settings).named, false);
    assert.equal(wake.hear('alice', 'Quelle heure est-il ?', 3000, 4200, settings).named, true);
    assert.equal(wake.hear('alice', 'Suite', 4500, 5000, settings).named, false);
  }
});

test('la fenêtre porte sur le début de la phrase et expire par personne', () => {
  const wake = new WakeCalls();
  wake.hear('alice', 'Amadeus', 0, 1000, settings);
  wake.hear('bob', 'Amadeus', 1000, 2000, settings);
  assert.equal(wake.hear('alice', 'Salut', 11001, 12500, settings).named, false);
  assert.equal(wake.hear('bob', 'Salut', 11999, 15000, settings).named, true);
  wake.hear('bob', 'Kurisu', 16000, 17500, settings);
  wake.clear();
  assert.equal(wake.hear('bob', 'Salut', 18000, 19000, settings).named, false);
});

test('une question dans le même souffle déclenche la réponse normale', () => {
  for (const phrase of ['Amadeus, tu es là ?', 'Bonjour Kurisu', 'Amadeus, 2 ?', 'Amadeus、元気？']) {
    const result = new WakeCalls().hear('alice', phrase, 0, 2000, settings);
    assert.equal(result.wait, false, phrase);
    assert.equal(result.named, true);
  }
});

const others = otherNames([
  { id: 'alice', names: ['Alice', 'Alice_21'] },
  { id: 'bob', names: ['Bob (PS5)', 'Maxime_42', 'Vik'] },
], 'alice', ['Max = Maxime_42', 'Ali = Alice', 'Minecraft']);

test('les pseudos, surnoms et changements de destinataire ferment la relance', () => {
  assert.ok(others.includes('maxime'));
  for (const word of ['alice', 'ali', 'minecraft']) assert.ok(!others.includes(word));
  for (const text of ['Max, tu viens ?', 'Eh Bob tu joues ?', 'Tu me couvres Vik ?',
    'Salut Maxime !', 'Je parle à Max.', 'Je ne te parlais pas.', 'Non pas à toi Amadeus', 'Les gars on lance ?',
    'Max tu en penses quoi d’Amadeus ?', 'Tu sais si elle comprend ce qu’on dit ?',
    'Amadeus elle a dit quoi ?', 'Je parlais à Amadeus', 'Tu as entendu Amadeus ?']) {
    const wake = new WakeCalls();
    wake.hear('alice', 'Amadeus ?', 0, 1000, settings, { others });
    const call = wake.hear('alice', text, 2000, 3000, settings, { others });
    assert.ok(call.away, text);
    assert.equal(call.named, false, text);
    assert.equal(wake.hear('alice', 'Et toi ?', 3100, 4000, settings, { others }).named, false);
  }
});

test('parler de Max à Amadeus, ou poser une vraie question après le nom seul', () => {
  for (const text of ['Tu penses quoi de Max ?', 'Tu peux jouer avec Vik ?', 'Pourquoi ?',
    'Amadeus, tu connais Bob ?', 'Salut Kurisu, tu en penses quoi de Max ?',
    'Amadeus, elle est bien ma voiture ?', 'Et toi ?', 'Tu as dit quoi, Amadeus ?']) {
    const wake = new WakeCalls();
    wake.hear('alice', 'Amadeus ?', 0, 1000, settings, { others });
    assert.ok(wake.hear('alice', text, 1500, 1700, settings, { others }).named, text);
  }
  assert.equal(new WakeCalls().hear('alice', 'Amadeusienne', 0, 500, settings, others).named, false);
});

test('en tête-à-tête les personnes absentes et les mentions ne ferment pas la relance', () => {
  const people = [{ id: 'alice', names: ['Alice'] }];
  const solo = audience(people, 'alice', ['Max = Maxime_42']);
  const wake = new WakeCalls();
  assert.equal(solo.solo, true);
  assert.equal(wake.hear('alice', 'Amadeus ?', 0, 500, settings, solo).wait, true);
  assert.equal(wake.hear('alice', 'Max tu le connais ?', 600, 800, settings, solo).named, true);
  assert.equal(wake.hear('alice', 'Tu as entendu Amadeus ?', 900, 1100, settings, solo).named, true);
  assert.equal(wake.hear('alice', 'Pourquoi ?', 1200, 1500, settings, solo).named, false);
  assert.equal(wake.hear('alice', 'Je ne te parlais pas', 1600, 1800, settings, solo).away, 'dismissed');
  assert.equal(audience([], 'alice', []).solo, false);
  assert.equal(audience(people, 'ssrc:42', []).solo, false);
  assert.equal(audience([...people, { id: 'bob', names: [] }], 'alice', []).solo, false);
});
