import assert from 'node:assert/strict';
import { test } from 'node:test';
import { WakeCalls } from '../wake.mjs';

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
