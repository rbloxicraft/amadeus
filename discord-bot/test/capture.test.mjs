import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

// Exercer le découpage du son reçu sans compte, micro ni connexion à Discord.
function microphone() {
  const heard = [];
  const window = {
    WebSocket: class {},
    RTCPeerConnection: class {
      addEventListener(name, fn) { this[name] = fn; }
    },
    __amadeusHeard: (...args) => heard.push(args),
  };
  const proc = { connect() {} };
  runInNewContext(readFileSync(new URL('../page-inject.js', import.meta.url), 'utf8'), {
    window, navigator: { mediaDevices: { getUserMedia() {} } }, btoa, performance,
    MediaStream: class {},
    Audio: class { async play() {} },
    AudioContext: class {
      createMediaStreamSource() { return { connect() {} }; }
      createScriptProcessor() { return proc; }
    },
  });
  window.__amadeus.ssrcUser.set(123, 'alice');
  new window.RTCPeerConnection().track({
    track: { kind: 'audio', addEventListener() {} },
    receiver: { getSynchronizationSources: () => [{ source: 123 }] },
  });
  function feed(count, level) {
    const data = new Float32Array(2048).fill(level);
    for (let i = 0; i < count; i++) {
      proc.onaudioprocess({ inputBuffer: { getChannelData: () => data } });
    }
  }
  return { feed, heard, window };
}

test('conserve le début faible, oublie le bruit ancien et identifie la piste', () => {
  const { feed, heard, window } = microphone();
  feed(1, 0.8);
  feed(20, 0);
  assert.equal(heard.length, 0);
  feed(4, 0.009);
  feed(8, 0.1);
  feed(12, 0);
  assert.equal(heard.length, 2);
  const [user, ssrc, b64, seconds, token, early] = heard[1];
  assert.equal(early, false);
  assert.ok(token);
  assert.deepEqual(heard[0], [user, ssrc, b64, seconds, token, true]);
  assert.equal(user, 'alice');
  assert.equal(ssrc, 123);
  const pcm = Buffer.from(b64, 'base64');
  assert.equal(pcm.readInt16LE(0), Math.round(0.009 * 32767));
  assert.equal(pcm.readInt16LE(6000), Math.round(0.1 * 32767));
  assert.equal(seconds, 24 * 2048 / 48000);
  assert.equal(window.__amadeus.audioState().tracks, 1);
  assert.ok(window.__amadeus.audioState().lastFrameMs >= 0);
});

test('anticipe à 213 ms, confirme seulement à 512 ms et invalide même sur une syllabe faible', () => {
  for (const level of [0.005, 0.2]) {
    const { feed, heard } = microphone();
    feed(10, 0.2);
    feed(5, 0);
    assert.equal(heard.length, 1);
    assert.equal(heard[0][5], true);
    feed(2, level);
    feed(level > 0.012 ? 11 : 4, 0);
    assert.equal(heard.length, 1);
    feed(1, 0);
    assert.equal(heard.length, 2);
    assert.equal(heard[1][4], null);
    assert.equal(heard[1][5], false);
  }
});

test('ne lance pas Whisper sur la pause après le nom ou avec un délai court', () => {
  const { feed, heard, window } = microphone();
  feed(15, 0.2);
  feed(4, 0.009);
  feed(4, 0);
  assert.equal(heard.length, 0);
  feed(7, 0.2);
  feed(12, 0);
  assert.equal(heard.length, 2);
  assert.equal(heard[0][4], heard[1][4]);
  window.__amadeus.endSilence = 0.25;
  feed(12, 0.2);
  feed(6, 0);
  assert.equal(heard.length, 3);
  assert.equal(heard[2][5], false);
});

test('enchaîne les blocs sans silence ajouté et repart immédiatement après un retard', () => {
  const starts = [];
  let now = 0;
  const window = { WebSocket: class {}, RTCPeerConnection: class {} };
  runInNewContext(readFileSync(new URL('../page-inject.js', import.meta.url), 'utf8'), {
    window, navigator: { mediaDevices: { getUserMedia() {} } }, atob,
    AudioContext: class {
      get currentTime() { return now; }
      createMediaStreamDestination() { return {}; }
      createGain() { return { gain: {}, connect() {} }; }
      createOscillator() { return { frequency: {}, connect() {}, start() {} }; }
      createBuffer(_, length, rate) {
        return { duration: length / rate, getChannelData: () => new Float32Array(length) };
      }
      createBufferSource() { return { connect() {}, start(t) { starts.push(t); }, stop() {} }; }
    },
  });
  const audio = window.__amadeus;
  const pcm = Buffer.alloc(38400).toString('base64'); // 400 ms
  audio.play(pcm, true, false);
  now = starts[0] + 0.38;
  assert.equal(audio.play(pcm, false, false).gap, 0);
  assert.equal(starts[1], starts[0] + 0.4);
  now = starts[1] + 0.48;
  const late = audio.play(pcm, false, false);
  assert.equal(Math.round(late.gap * 1000), 80);
  assert.ok(late.delay < 0.01);
  audio.stop();
  assert.equal(audio.remaining(), 0);
  assert.ok(audio.play(pcm, true, true).delay < 0.01);
});
