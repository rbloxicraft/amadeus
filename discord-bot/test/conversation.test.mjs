import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canJoin, latency, previewImage, wantsFrame } from '../conversation.mjs';

test('intervention sur une question ouverte, sans voler la suite d’un appel', () => {
  const cfg = { spontaneous: true, reply_mode: 'name', spontaneous_delay: 120 };
  const q = 'Quelqu’un sait comment ça marche ?';
  assert.ok(canJoin(q, cfg, 120000, 0, false));
  assert.ok(canJoin('À votre avis, on fait quoi ?', cfg, 120000, 0, false));
  assert.ok(!canJoin(q, cfg, 119999, 0, false));
  assert.ok(!canJoin(q, cfg, 120000, 0, true));
  assert.ok(!canJoin(q, { ...cfg, spontaneous: false }, 120000, 0, false));
  assert.ok(!canJoin(q, { ...cfg, reply_mode: 'owner' }, 120000, 0, false));
  assert.ok(!canJoin('Je joue à un jeu', cfg, 120000, 0, false));
});

test('la vision attend une demande et refuse les domaines externes', async () => {
  assert.ok(wantsFrame('Amadeus, regarde mon stream !'));
  assert.ok(wantsFrame('Tu vois quoi sur mon écran ?'));
  assert.ok(!wantsFrame('Ne regarde pas mon stream.'));
  assert.ok(!wantsFrame('Je lance un stream.'));
  assert.ok(!wantsFrame('Bonjour'));
  assert.equal(await previewImage({ getPreview: async () => 'https://discord.com.example.org/test' }), null);
});

test('les délais correspondent au premier son, sans double comptage', () => {
  assert.deepEqual(latency({ end: 100, queued: 600, stt: 1000, say: 1700 }, 1950),
    { wait: 500, stt: 400, brain: 700, voice: 250, total: 1850 });
});
