// ============================================================
//  AMADEUS — le compte Amadeus dans un VRAI Discord (Edge en arrière-plan) :
//    - rejoint le salon vocal comme un utilisateur normal ;
//    - parle : le micro de la page est remplacé par la voix de Kurisu (page-inject.js) ;
//    - écoute : le son de chaque participant, capté dans la page (déjà déchiffré par
//      Discord), transcrit par Whisper (mode Discord, port 8643) ;
//    - diffuse la scène (onglet « Amadeus Stage ») avec le partage d'écran de Discord.
//  Une connexion du même compte (sans vocal) donne les pseudos, la
//  liste des serveurs/salons et qui est dans le vocal.
//
//  Compte utilisateur piloté par un programme : contraire aux conditions de Discord,
//  à tes risques. Connexion au compte : une fois, à la main, dans la fenêtre Discord.
// ============================================================
import 'dotenv/config';
import { canJoin, latency, previewImage, wantsFrame } from './conversation.mjs';
import { audience, WakeCalls } from './wake.mjs';
import { offense, assess, ruleKey } from '../frontend/js/moderation.mjs';
import { Client } from '@lng2004/discord.js-selfbot-v13';
import puppeteer from 'puppeteer-core';
import WebSocket from 'ws';
import { spawn } from 'node:child_process';
import { wavTo48k } from './pcm.mjs';
import { mkdirSync, existsSync, readFileSync, writeFileSync, appendFileSync, statSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const API = process.env.AMADEUS_API || 'http://127.0.0.1:8643';
const TOKEN = process.env.DISCORD_USER_TOKEN;
const DATA = process.env.AMADEUS_DATA_DIR || path.resolve(HERE, '..', 'data', 'discord');
mkdirSync(DATA, { recursive: true });
const PROFILE = path.join(DATA, 'discord-profile');   // session Discord d'Amadeus
const LOGFILE = path.join(DATA, 'amadeus-client.log');
const MUTESFILE = path.join(DATA, 'moderation.json');   // mutes à lever
const INJECT = readFileSync(path.join(HERE, 'page-inject.js'), 'utf8');
const STAGE_TITLE = 'Amadeus Stage';
const BROWSERS = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

/* journal : console + fichier. logConsole : console seulement (ce que les gens disent
   sans s'adresser à elle n'est pas gardé sur le disque) */
const log = (...a) => {
  const line = `${new Date().toISOString().slice(11, 19)} ${a.join(' ')}`;
  console.log(line);
  try { appendFileSync(LOGFILE, `${line}\n`); } catch { /* journal facultatif */ }
};
const logConsole = (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);
try {                                     // un journal par lancement (+ le précédent)
  if (statSync(LOGFILE).size > 0) renameSync(LOGFILE, LOGFILE.replace(/\.log$/, '.old.log'));
} catch { /* pas encore de journal */ }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let settings = null;
let hub = null;
let browser = null, stopping = false;
let page = null;               // la page Discord
let wantVoice = false;         // être dans le vocal (rejoindre / quitter depuis /admin)
const client = new Client();   // pseudos, salons, présents ; modération (déconnexion, mute)
const measurements = [];
const state = { thinking: false, speaking: false, here: false, vision: '' };   // here : en vocal depuis cette fenêtre

// ------------------------------------------------------------ backend (hub)

function hubSend(msg) { if (hub?.readyState === WebSocket.OPEN) hub.send(JSON.stringify(msg)); }
function adminLog(kind, who, text) { hubSend({ type: 'log', kind, who, text, t: Date.now() }); }

function connectHub() {
  hub = new WebSocket(`${API.replace(/^http/, 'ws')}/ws/bot`);
  hub.on('open', () => { log('Relié au backend Amadeus'); sendStatus(); });
  hub.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    if (m.type === 'settings') onSettings(m.settings);
    else if (m.type === 'shutdown') shutdown();
    else if (m.type === 'command') onCommand(m).catch((e) => log('commande :', e.message));
  });
  hub.on('close', () => setTimeout(connectHub, 2000));
  hub.on('error', () => {});
}

// ------------------------------------------------------------ état du vocal (connexion sans vocal)

function guild() { return settings?.guild_id ? client.guilds.cache.get(settings.guild_id) : null; }
function myVoice() { return guild()?.voiceStates.cache.get(client.user?.id) || null; }
function inVoice() { const v = myVoice(); return !!v?.channelId && v.channelId === settings?.voice_channel_id; }
/* vraiment connecté depuis CETTE fenêtre : l'état Discord peut garder quelques secondes
   une ancienne session ; le bouton « Disconnect » n'existe que si la page est en vocal */
async function pageInVoice() { return !!(await find(LABELS.disconnect)); }

function sendStatus() {
  const g = guild();
  const v = myVoice();
  const ch = state.here && v?.channelId ? g?.channels.cache.get(v.channelId) : null;
  const members = ch
    ? [...g.voiceStates.cache.values()].filter((s) => s.channelId === ch.id && s.id !== client.user?.id)
      .map((s) => ({ id: s.id, name: s.member?.displayName || s.id, streaming: !!s.streaming }))
    : [];
  hubSend({
    type: 'status', ready: !!state.ready, login: !!state.login, user: client.user?.globalName || client.user?.username || null,
    guild: ch ? g.name : null, channel: ch?.name || null,
    connected: !!ch, streaming: !!v?.streaming, members, audio: state.audio,
    thinking: state.thinking, speaking: state.speaking, vision: state.vision,
    performance: { measurements, model: state.model, vision: state.usedFrame, queued: sttQueue.length, dropped: sttDropped },
    guilds: [...client.guilds.cache.values()].map((gg) => ({
      id: gg.id, name: gg.name,
      voice: [...gg.channels.cache.values()].filter((c) => c.isVoice?.()).map((c) => ({ id: c.id, name: c.name })),
    })),
  });
}
setInterval(sendStatus, 3000);

function nameOf(userId) {
  if (!userId || userId.startsWith('ssrc:')) return 'Quelqu\'un';
  return guild()?.members.cache.get(userId)?.displayName || client.users.cache.get(userId)?.username || 'Quelqu\'un';
}

/* Pseudos des gens dans le vocal (+ surnoms des réglages), pour que Whisper les écrive
   correctement et que le cerveau sache de qui on parle.
   - whisper : forme « parlée » (sans « (PS5) », « _ », emoji…)
   - brain : pseudos tels quels et « surnom = pseudo » */
function spoken(name) {
  return name.replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/[_.\-]+/g, ' ')
    .replace(/[^\p{L}\p{N}' ]/gu, ' ').replace(/\s+/g, ' ').trim();
}
function listeners(speaker) {
  const people = [];
  const g = guild(), channel = myVoice()?.channelId;
  if (g && channel) {
    for (const s of g.voiceStates.cache.values()) {
      if (s.channelId !== channel || s.id === client.user?.id || s.member?.user.bot) continue;
      people.push({ id: s.id, names: s.member ? [s.member.displayName, s.member.user.globalName, s.member.user.username] : [] });
    }
  }
  return audience(people, speaker, settings.stt_words);
}

function knownNames() {
  const g = guild(), v = myVoice();
  const names = new Set();
  if (g && v?.channelId) {
    for (const s of g.voiceStates.cache.values()) {
      if (s.channelId !== v.channelId || s.id === client.user?.id || !s.member) continue;
      names.add(s.member.displayName);
      if (s.member.user.globalName && s.member.user.globalName !== s.member.displayName) names.add(s.member.user.globalName);
    }
  }
  const brain = [...names], whisper = new Set([...names].map(spoken).filter((n) => n.length > 1));
  // les mots qui l'appellent (réglages) : écrits tels quels par Whisper, pas « ma qui c'est »
  for (const w of settings?.wake_words || []) if (w.length > 2) whisper.add(w.replace(/^./, (c) => c.toUpperCase()));
  for (const w of settings?.stt_words || []) {
    const [said, who] = w.split('=').map((x) => x.trim());
    if (said) whisper.add(said);
    if (said && who) brain.push(`« ${said} » = ${who}`);
    else if (said) brain.push(said);
  }
  return { whisper: [...whisper].join(', ').slice(0, 300), brain };
}

// ------------------------------------------------------------ navigateur + Discord

async function launch(visible = false) {
  const exe = BROWSERS.find((p) => existsSync(p));
  if (!exe) throw new Error('ni Edge ni Chrome trouvé');
  const w = settings?.stream_width || 1280, h = settings?.stream_height || 720;
  const instance = await puppeteer.launch({
    executablePath: exe, headless: !visible, userDataDir: PROFILE, defaultViewport: null,
    ignoreDefaultArgs: ['--enable-automation'],
    args: [
      `--window-size=${w},${h + 32}`,
      // partage d'écran : la fenêtre/l'onglet « Amadeus Stage » est choisi tout seul.
      // (PAS de --use-fake-ui-for-media-stream : il choisit l'écran entier ; le micro
      // n'en a pas besoin, c'est le micro virtuel injecté dans la page)
      `--auto-select-tab-capture-source-by-title=${STAGE_TITLE}`,

      '--mute-audio',                    // le son de l'appel ne sort pas sur tes haut-parleurs
      '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling', '--autoplay-policy=no-user-gesture-required',
      '--enable-gpu', '--ignore-gpu-blocklist', '--no-first-run', '--no-default-browser-check',
    ],
  });
  browser = instance;
  browser.on('disconnected', () => {
    if (!stopping && browser === instance) { log('Navigateur fermé : arrêt.'); process.exit(1); }
  });
  const [first] = await browser.pages();
  if (!visible) {
    // Capture uniquement cet onglet. Le bureau Windows n'est jamais sélectionné.
    const stage = first || await browser.newPage();
    await stage.setViewport({ width: Number(w), height: Number(h) });
    await stage.goto(API + '/stage', { waitUntil: 'domcontentloaded' });
  }
  page = visible && first ? first : await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.setBypassCSP(true);
  await page.exposeFunction('__amadeusActivity', activity);
  await page.exposeFunction('__amadeusHeard', (...args) => {
    try { onHeard(...args); } catch (e) { log('écoute :', e.message); }
  });
  await page.evaluateOnNewDocument(INJECT);
  await page.goto('https://discord.com/app', { waitUntil: 'domcontentloaded' });
  await ensureLoggedIn(visible);
}

async function shutdown() {
  if (stopping) return;
  stopping = true;
  wantVoice = false;
  interrupt();
  const timeout = setTimeout(() => process.exit(0), 4500);
  try {
    if (page && state.here) {
      const quit = await find(LABELS.disconnect);
      if (quit) await click(quit);
    }
  } catch { /* page déjà fermée */ }
  await browser?.close().catch(() => {});
  client.destroy();
  clearTimeout(timeout);
  process.exit(0);
}

async function loggedIn() {
  if (/\/login|\/register/.test(page.url())) return false;
  return page.evaluate(() => !!document.querySelector(
    '[data-list-id="guildsnav"], [class*="guilds_"], [class*="sidebar_"], [class*="panels_"]'));
}

async function ensureLoggedIn(visible = false) {
  for (let i = 0; ; i++) {
    if (await loggedIn()) {
      if (!visible) return;
      // Discord vient de renouveler la session du profil réservé.
      await sleep(1500);
      state.login = false;
      sendStatus();
      break;
    }
    if (!visible && i >= 3 && /\/(login|register)/.test(page.url())) {
      state.login = true;
      sendStatus();
      log('Connecte-toi au compte AMADEUS dans la fenêtre Discord (une seule fois).');
      adminLog('info', null, 'Connexion requise : connecte le compte Amadeus dans la fenêtre Discord');
      break;
    }
    await sleep(2000);
  }
  const old = browser;
  browser = null;
  await old.close();
  if (!stopping) await launch(!visible);
}

const LABELS = {
  join: /^(rejoindre( le)?( salon)? vocal|join voice|rejoindre)$/i,
  disconnect: /^(se )?d[ée]connecter$|^disconnect$/i,
  mute: /(rendre muet|r[ée]activer (le )?micro|couper (le )?micro|d[ée]sactiver (le )?micro|^(un)?mute$|^micro$)/i,
  deafen: /(sourdine|r[ée]activer le son|d[ée]sactiver le son|^(un)?deafen$|^casque$)/i,
  share: /(partager (ton |votre )?[ée]cran|share (your )?screen|^partager$)/i,
  stopShare: /(arr[êe]ter (le )?(stream|partage|live)|stop (stream|streaming|sharing))/i,
  golive: /^(go live|passer en direct|lancer le (live|stream)|commencer|d[ée]marrer)$/i,
};

async function buttons() {
  return page.evaluate(() => [...document.querySelectorAll('button, [role="button"], [role="switch"]')]
    .filter((b) => b.offsetParent !== null)
    .map((b, i) => {
      b.dataset.amadeusIdx = String(i);
      return { i, label: (b.getAttribute('aria-label') || '').trim(), text: (b.innerText || '').trim().slice(0, 40) };
    }));
}
async function find(re) { return (await buttons()).find((b) => re.test(b.label) || re.test(b.text)); }
async function click(b) { await page.evaluate((i) => document.querySelector(`[data-amadeus-idx="${i}"]`)?.click(), b.i); }
async function dumpButtons(why) {
  const list = (await buttons()).map((b) => b.label || b.text).filter(Boolean);
  log(`${why} — boutons visibles : ${[...new Set(list)].slice(0, 70).join(' | ')}`);
}

async function joinVoice() {
  const { guild_id: g, voice_channel_id: c } = settings;
  if (!g || !c) throw new Error('aucun salon choisi (page de configuration)');
  await page.goto(`https://discord.com/channels/${g}/${c}`, { waitUntil: 'domcontentloaded' });
  await ensureLoggedIn();
  await sleep(3000);
  if (!(inVoice() && await pageInVoice())) {
    const j = await find(LABELS.join);
    if (!j) { await dumpButtons('bouton « Rejoindre le vocal » introuvable'); throw new Error('rejoindre le vocal : bouton introuvable'); }
    await click(j);
    for (let i = 0; i < 30 && !(inVoice() && await pageInVoice()); i++) await sleep(500);
    if (!(inVoice() && await pageInVoice())) { await dumpButtons('vocal non rejoint'); throw new Error('vocal non rejoint'); }
  }
  log(`Dans le vocal (${guild()?.channels.cache.get(c)?.name}).`);
  adminLog('info', null, `A rejoint « ${guild()?.channels.cache.get(c)?.name} »`);
}

async function leaveVoice() {
  clearConversation();
  interrupt();
  const b = await find(LABELS.disconnect);
  if (b) await click(b);
  for (let i = 0; i < 10 && myVoice()?.channelId; i++) await sleep(500);
  adminLog('info', null, 'A quitté le vocal');
}

/* micro et son réactivés (Discord garde l'état d'une session à l'autre) */
async function unmute() {
  const v = myVoice();
  if (v?.selfDeaf) { const d = await find(LABELS.deafen); if (d) { await click(d); await sleep(800); } }
  if (myVoice()?.selfMute) { const m = await find(LABELS.mute); if (m) { await click(m); await sleep(800); } }
}

async function startShare() {
  const s = await find(LABELS.share);
  if (!s) { await dumpButtons('bouton « Partager l\'écran » introuvable'); throw new Error('partage : bouton introuvable'); }
  await click(s);
  await sleep(2500);
  const go = await find(LABELS.golive);
  if (go) { await click(go); await sleep(2500); }
  for (let i = 0; i < 20 && !myVoice()?.streaming; i++) await sleep(500);
  if (!myVoice()?.streaming) { await dumpButtons('partage non démarré'); throw new Error('partage non démarré'); }
  log('Stream de la scène en cours.');
  adminLog('info', null, 'Go Live lancé (partage de la scène)');
}

async function stopShare() {
  const b = await find(LABELS.stopShare);
  if (b) await click(b);
}

/* boucle d'entretien : vocal, micro, stream (toutes les 3 s) */
async function keepAlive() {
  let failures = 0;
  while (!stopping) {
    try {
      if (settings && client.isReady()) {
        // la page Discord a pu se recharger : réglage d'écoute remis à chaque tour
        state.audio = await page.evaluate((s) => {
          if (!window.__amadeus) return null;
          window.__amadeus.endSilence = s;
          return window.__amadeus.audioState();
        }, settings.end_silence_s);
        const pageIn = await pageInVoice();
        const here = inVoice() && pageIn;
        if (here !== state.here) { state.here = here; sendStatus(); }
        if (wantVoice && !here) { await joinVoice(); failures = 0; }
        else if (!wantVoice && pageIn) await leaveVoice();
        else if (wantVoice) {
          const v = myVoice();
          if (v?.selfMute || v?.selfDeaf) await unmute();
          if (settings.stream_enabled && !myVoice()?.streaming) await startShare();
          else if (!settings.stream_enabled && myVoice()?.streaming) await stopShare();
        }
        failures = 0;
      }
    } catch (e) {
      failures++;
      log('Erreur :', e.message);
      if (failures === 1) adminLog('error', null, e.message);
      await sleep(Math.min(60_000, 4000 * failures));
    }
    await sleep(3000);
  }
}

// ------------------------------------------------------------ écoute

const HALLUCINATION = /sous-titr|amara\.org|merci d'avoir regard|thanks for watching|ご視聴|字幕|チャンネル登録/i;
// Le backend mémorise déjà les questions et les réponses. Ne lui transmettre
// ici que les conversations ambiantes entendues dans le salon actuel.
const recent = [];
let conversation = 0;
function clearConversation() {
  activity();
  state.vision = '';
  conversation++;
  recent.length = sttQueue.length = 0;
  preview = null;
  wake.clear();
  toAmadeus.clear();
  follow = { userId: null, until: 0 };
  deferred = null;
}
let follow = { userId: null, until: 0 };
let deferred = null;   // ce que la personne a enchaîné pendant qu'Amadeus lui répondait encore

function remember(line) {
  if (settings.context_lines <= 0) return;
  recent.push(line);
  recent.splice(0, Math.max(0, recent.length - settings.context_lines));
}

function wav(pcm, rate, ch) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(ch, 22); h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * ch * 2, 28); h.writeUInt16LE(ch * 2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

function repetitive(text) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}']+/gu) || [];
  if (words.length < 4) return false;
  const counts = {};
  for (const w of words) counts[w] = (counts[w] || 0) + 1;
  return Math.max(...Object.values(counts)) / words.length >= 0.6;
}

/* File de transcription : UNE phrase à la fois chez Whisper. Envoyer tout en parallèle
   (chaque bout de phrase de chaque personne) saturait le GPU : la file grossissait sans
   fin et elle comprenait avec des minutes de retard. Ici, les bouts d'une même personne
   qui attendent leur tour sont regroupés en un seul passage (Whisper coûte presque autant
   pour 1 s que pour 20 s d'audio), et une phrase trop vieille est abandonnée : mieux vaut
   en rater une que répondre à côté avec une minute de retard. */
const STT_STALE_MS = 8000;
const STT_TIMEOUT_MS = 15000;  // inclut le délai de bascule et la transcription sur CPU
const STT_GAP = Buffer.alloc(16000 * 2 * 0.3);    // 0,3 s de silence entre deux bouts regroupés
const sttQueue = [];
let sttRunning = false, sttDropped = 0;
let preview = null;

function onHeard(user, ssrc, b64, secs, token, early) {
  if (!settings || secs < settings.min_speech_s) return;
  if (user && (user === client.user?.id || settings.ignore_ids.includes(user))) return;
  // Ne jamais empiler les essais ni concurrencer la synthèse. Seul l'envoi
  // définitif peut déclencher une réponse ou une action de modération.
  if (early && (!user || !token || busy() || sttRunning || sttQueue.length)) return;
  if (!early) activity();
  const userId = user || `ssrc:${ssrc}`;
  const pcm = Buffer.from(b64, 'base64');
  if (early) {
    const draft = { token, userId, secs, started: Date.now() };
    preview = draft;
    setTimeout(() => { if (preview === draft) preview = null; }, 1000);
    sttQueue.push({ pcm: [pcm], draft });
    return pumpStt();
  }
  const tEnd = Date.now() - settings.end_silence_s * 1000;
  const tStart = Date.now() - secs * 1000 + 170;  // la page garde 170 ms avant la voix
  // La file sérialise les deux passages, même si Whisper travaille toujours.
  const cached = token && preview?.token === token && preview.userId === userId && preview.secs === secs
    ? preview : null;
  if (preview?.userId === userId) preview = null;
  // Figer la présence au moment de la parole, avant l'attente de Whisper.
  const room = listeners(userId);
  const q = sttQueue.find((x) => x.userId === userId && x.room.solo === room.solo && x.secs + secs < 28);
  if (q) { q.pcm.push(STT_GAP, pcm); q.secs += secs + 0.3; q.tEnd = tEnd; q.cached = null; }
  else sttQueue.push({ user, userId, pcm: [pcm], secs, tStart, tEnd, cached, room });
  pumpStt();
}

async function pumpStt() {
  if (sttRunning) return;
  sttRunning = true;
  try {
    while (sttQueue.length) {
      const job = sttQueue.shift();
      if (job.draft) {
        try { job.draft.text = await recognize(job.pcm, true); }
        catch { /* En cas d'échec, la phrase complète sera transcrite normalement. */ }
        continue;
      }
      if (Date.now() - job.tEnd > STT_STALE_MS) {           // trop en retard : abandonnée
        sttDropped++;
        if (sttDropped === 1 || sttDropped % 20 === 0) log(`Transcription en retard : ${sttDropped} phrase(s) abandonnée(s) (carte graphique trop chargée ?)`);
        continue;
      }
      try { await transcribe(job); } catch (e) {
        const reason = e.name === 'TimeoutError' ? 'serveur sans réponse après 15 s' : e.message;
        log('écoute :', reason);
        adminLog('error', null, `Transcription impossible (${reason}). L’écoute continue.`);
      }
    }
  } finally { sttRunning = false; }
}

async function recognize(pcm, early = false) {
  const fd = new FormData();
  if (early) fd.append('early', 'true');
  fd.append('audio', new Blob([wav(Buffer.concat(pcm), 16000, 1)], { type: 'audio/wav' }), 'speech.wav');
  fd.append('language', settings.stt_language);
  fd.append('names', knownNames().whisper);
  const r = await fetch(`${API}/api/stt`, {
    method: 'POST', body: fd, signal: AbortSignal.timeout(STT_TIMEOUT_MS),
  });
  if (!r.ok) throw new Error(`STT ${r.status}`);
  const result = await r.json();
  return result.deferred ? null : (result.text || '').trim();
}

async function transcribe({ user, userId, pcm, secs, tStart, tEnd, cached, room }) {
  const origin = conversation;
  const t0 = cached?.text != null ? cached.started : Date.now();
  const member = user && !guild()?.members.cache.has(user) ? guild()?.members.fetch(user).catch(() => {}) : null;
  const text = cached?.text ?? await recognize(pcm);
  const sttDone = Date.now();
  const f = (ms) => (ms / 1000).toFixed(1);
  logConsole(`[stt] ${f(secs * 1000)} s d'audio : attente ${f(t0 - tEnd)} s, Whisper ${f(sttDone - t0)} s, file ${sttQueue.length}`);
  if (member) await Promise.race([member, sleep(80)]);
  if (origin !== conversation) return;
  if (text.replace(/[\s.,!?…。、]/g, '').length < 2 || HALLUCINATION.test(text) || repetitive(text)) return;
  heard(userId, text, tStart, { end: tEnd, queued: t0, stt: sttDone }, room);
}

const wake = new WakeCalls();
const busy = () => state.thinking || state.speaking || pumping || queue.length > 0;

let joining = false, joinTimer, lastActivity = 0, lastReply = -Infinity;
function activity() {
  lastActivity = Date.now();
  clearTimeout(joinTimer);
  if (joining && state.thinking && !state.speaking) interrupt();
}

function considerJoining(userId, who, text) {
  const namePending = () => [...wake.waiting.values()].some(t => Date.now() <= t);
  if (!/^\d+$/.test(userId) || busy() || !canJoin(text, settings, Date.now(), lastReply, namePending())) return;
  clearTimeout(joinTimer);
  const heardAt = lastActivity;
  joinTimer = setTimeout(async () => {
    if (!settings.spontaneous || settings.reply_mode !== 'name' || !inVoice() || busy() || namePending()
        || lastActivity !== heardAt || sttRunning || sttQueue.length
        || guild()?.voiceStates.cache.get(userId)?.channelId !== settings.voice_channel_id) return;
    const silent = await page.evaluate(() => performance.now() - window.__amadeus.lastVoice >= 1500).catch(() => false);
    if (!silent || busy() || !settings.spontaneous || lastActivity !== heardAt || !inVoice() || namePending()) return;
    if (recent.at(-1) === `${who}: ${text}`) recent.pop();
    adminLog('info', null, 'Intervention spontanée');
    await reply(userId, who, text, null, { spontaneous: true }).catch(replyFailed);
  }, 1600);
}

async function streamFrame(id) {
  const g = guild();
  const voice = g?.voiceStates.cache.get(id);
  const valid = () => settings.vision_enabled && state.here && inVoice() && g === guild()
    && id !== client.user?.id && g?.voiceStates.cache.get(id)?.channelId === settings.voice_channel_id
    && g?.voiceStates.cache.get(id)?.streaming;
  if (!voice || !valid()) return null;
  const peers = [...g.voiceStates.cache.values()].filter(s => s.channelId === voice.channelId && s.id !== client.user?.id);
  let frame = null;
  if (peers.filter(s => s.streaming).length === 1 && !peers.some(s => s.selfVideo)) {
    frame = await page.evaluate(() => window.__amadeus?.frame()).catch(() => null);
  }
  const live = !!frame;
  if (!frame) frame = await Promise.race([previewImage(voice).catch(() => null), sleep(3500).then(() => null)]);
  if (!frame || frame.length > 900000 || !valid()) return null;
  state.vision = (live ? 'Image en direct' : 'Aperçu Discord, décalage possible') + ' · ' + nameOf(id);
  adminLog('info', null, state.vision);
  return frame;
}

/* « Suite de conversation » : la personne à qui elle répond peut continuer sans la nommer,
   aussi longtemps qu'elle enchaîne. Compte : avoir COMMENCÉ à parler (tStart) dans le délai
   après la fin de la voix d'Amadeus (fin de phrase et transcription non décomptées). Ce
   qu'elle dit pendant qu'Amadeus lui répond encore est gardé et traité juste après. */
function heard(userId, text, tStart, timing, room) {
  clearTimeout(joinTimer);
  const who = nameOf(userId);
  const { named, wait, continuation, away } = wake.hear(userId, text, tStart, timing.end, settings, room);
  if (away) {
    endFollow(userId);
    // Une phrase mieux identifiée peut arriver avant le premier son de la précédente.
    if (checkingUser === userId) interrupt();
  }
  const isOwner = settings.owner_id && userId === settings.owner_id;
  // « Merci. », « À bientôt ! » seuls : souvent inventés par Whisper sur du bruit, et pas
  // une vraie relance de toute façon
  const filler = /^(merci( beaucoup)?|au revoir|à bientôt|bonne (soirée|nuit|journée)|ok|d'accord)[\s.!…]*$/i.test(text.trim());
  const talking = follow.userId === userId && !filler && !['ssrc:null', 'ssrc:undefined'].includes(userId);
  const followUp = talking && settings.follow_seconds > 0 && (busy() || tStart < follow.until);
  // Une relance implicite doit rester dans le sujet, même si le délai est encore ouvert.
  timing.checkAddress = !room.solo && !named && followUp && settings.reply_mode === 'name';
  timing.explicit = named;
  let answer;
  if (wait || away) answer = false;
  else if (settings.reply_mode === 'everyone') answer = true;
  else if (settings.reply_mode === 'owner') answer = named || isOwner;
  else answer = named || followUp;

  const reason = wait ? 'en attente de la suite' : away === 'dismissed' ? 'relance annulée' : away === 'other' ? 'autre interlocuteur'
    : away === 'mention' ? 'simple mention' : answer ? '' : 'sans réponse';
  adminLog('heard', who, text + (reason ? '  (' + reason + ')' : ''));
  if (settings.moderation && /^\d+$/.test(userId)) {
    const addressed = !wait && !away && (named || followUp);
    // La liste s'applique à tout le salon. Une pique et une insulte exigent une cible confirmée.
    const hit = offense(text, settings, false);
    if (hit) {
      recordOffense(userId, who, hit.reason, hit.count).catch(moderationFailed);
    } else if (addressed) {
      const rules = strikes;
      const checkTarget = () => {
        if (rules !== strikes) return;
        const jab = offense(text, settings, true);
        if (jab) recordOffense(userId, who, jab.reason, jab.count).catch(moderationFailed);
        else if (settings.moderate_insults) checkInsult(userId, who, text);
      };
      if (timing.checkAddress) timing.confirm = checkTarget;
      else checkTarget();
    }
  }
  if (wait) return;
  (answer ? log : logConsole)(`${who} : ${text}${answer ? '  → réponse' : ''}`);
  if (answer && busy()) {
    if (named && settings.interruptible) interrupt();
    else if (continuation || followUp && (text.split(/\s+/).length >= 2 || /^(pourquoi|comment|précise|développe)\b/i.test(text))) {
      deferred = { userId, who, timing, text: deferred?.userId === userId ? `${deferred.text} ${text}` : text };
      return;
    } else { remember(`${who}: ${text}`); return; }
  }
  if (!answer) {
    remember(`${who}: ${text}`);
    if ((!away || away === 'group') && settings.spontaneous && !offense(text, settings, false)) {
      considerJoining(userId, who, text);
    }
    return;
  }
  follow = { userId, until: 0 };
  reply(userId, who, text, timing).catch(replyFailed);
}

function endFollow(userId) {
  if (follow.userId === userId) follow = { userId: null, until: 0 };
  if (deferred?.userId === userId) deferred = null;
}

/* Amadeus a fini de parler : répond à ce que la personne a enchaîné entre-temps */
function flushDeferred() {
  if (!deferred || busy()) return;
  const d = deferred;
  deferred = null;
  follow = { userId: d.userId, until: 0 };
  reply(d.userId, d.who, d.text, d.timing).catch(replyFailed);
}

// ------------------------------------------------------------ modération
let strikes = new Map();
const pendingActions = new Set();
let mutes = {};              // userId → fin du mute (ms)
try { mutes = JSON.parse(readFileSync(MUTESFILE, 'utf8')); } catch { /* aucun mute en cours */ }
const saveMutes = () => { try { writeFileSync(MUTESFILE, JSON.stringify(mutes)); } catch { /* facultatif */ } };

/* chaque phrase adressée à Amadeus est jugée à part (même si elle n'y répond pas) */
const toAmadeus = new Map();   // userId → ses dernières phrases adressées à Amadeus
function checkInsult(userId, who, text) {
  const origin = conversation;
  const rules = strikes;
  const before = toAmadeus.get(userId) || [];
  toAmadeus.set(userId, [...before, text].slice(-3));
  fetch(`${API}/api/moderate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ speaker: who, message: text, before }),
  })
    .then((r) => r.json())
    .then((d) => (d.insult && rules === strikes && origin === conversation ? recordOffense(userId, who, 'insulte envers Amadeus', 1) : null))
    .catch(moderationFailed);
}
function moderationFailed(e) { log('modération :', e.message); adminLog('error', null, `Modération impossible : ${e.message}`); }

async function recordOffense(userId, who, why, count) {
  const vs = guild()?.voiceStates.cache.get(userId);
  if (!settings.moderation || !inVoice() || !vs?.channelId || vs.channelId !== settings.voice_channel_id) return;
  const key = settings.guild_id + '/' + userId;
  if (pendingActions.has(key) || vs.serverMute) return;
  const rules = strikes;
  const { next, total, limit, action, repeat, duration } = assess(rules.get(userId), count, Date.now(), settings);
  const reason = why + ' · ' + total + '/' + limit + (repeat ? ' · récidive' : '');
  let result = 'Infraction';
  pendingActions.add(key);
  try {
    if (action === 'mute') {
      await vs.setMute(true, 'Amadeus — modération du vocal');
      mutes[key] = Date.now() + duration * 1000;
      saveMutes();
      result = 'Micro coupé pour ' + duration + ' s';
    } else if (action === 'disconnect') {
      await vs.disconnect('Amadeus — modération du vocal');
      result = 'Déconnexion du vocal';
    } else if (action === 'log') {
      result = 'Seuil atteint sans sanction';
    }
    rules.set(userId, next);
    fetch(`${API}/api/discord/penalty`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: userId, name: who, guild: settings.guild_id }),
    }).catch(e => log('affinité', e.message));
    adminLog('moderation', who, result + ' · ' + reason);
    if (action) log('Modération', who, result, reason);
  } finally {
    pendingActions.delete(key);
  }
}

/* lève les mutes arrivés à échéance (la personne doit être en vocal pour ça) */
async function liftMutes() {
  for (const [key, until] of Object.entries(mutes)) {
    // Les anciens fichiers utilisent seulement le numéro du membre.
    const [guildId, id] = key.includes('/') ? key.split('/') : [settings?.guild_id, key];
    if (Date.now() < until) continue;
    const vs = client.guilds.cache.get(guildId)?.voiceStates.cache.get(id);
    if (!vs?.channelId) continue;                    // pas en vocal : au retour
    try {
      if (vs.serverMute) await vs.setMute(false, 'Amadeus : fin du mute');
      delete mutes[key];
      saveMutes();
      log(`Modération : mute levé pour ${nameOf(id)}`);
      adminLog('moderation', nameOf(id), 'Micro réactivé');
    } catch (e) { log('modération (démute) :', e.message); }
  }
}
setInterval(() => { if (client.isReady() && Object.keys(mutes).length) liftMutes(); }, 5000);

// ------------------------------------------------------------ répondre

function replyFailed(e) {
  if (e?.name === 'AbortError') return;  // coupée par une nouvelle question
  checkingUser = null;
  state.thinking = false;
  log('réponse :', e.message);
  adminLog('error', null, `Réponse impossible : ${e.message}`);
}

let turn = 0;
let chatAbort = null;
let checkingUser = null;
const queue = [];
let pumping = false;

function interrupt() {
  checkingUser = null;
  clearTimeout(joinTimer);
  joining = false;
  turn++;
  deferred = null;
  chatAbort?.abort();
  current?.abort.abort();   // la phrase en cours a déjà été retirée de la file
  for (const q of queue) q.abort.abort();
  queue.length = 0;
  page?.evaluate(() => window.__amadeus?.stop()).catch(() => {});
  setSpeaking(false);
  clearSubtitle(0);
  state.thinking = false;
}

async function reply(userId, who, text, timing, { spontaneous = false, watch = '' } = {}) {
  clearTimeout(joinTimer);
  const my = ++turn;
  joining = spontaneous;
  if (spontaneous || !timing) follow = { userId: null, until: 0 };
  lastReply = Date.now();
  state.thinking = true;
  sendStatus();
  const context = settings.context_lines > 0 ? recent.slice(-settings.context_lines) : [];
  if (Math.random() < 0.5) hubSend({ type: 'divergence' });
  chatAbort = new AbortController();
  // En cas de doute sur le destinataire, ne pas transmettre d'image au fournisseur.
  checkingUser = timing?.checkAddress ? userId : null;
  const visual = !spontaneous && (watch || (timing?.explicit && wantsFrame(text)));
  const frame = visual && settings.vision_enabled ? await streamFrame(watch || userId) : null;
  if (my !== turn) return;
  if (visual && !frame) {
    state.vision = settings.vision_enabled ? 'Partage indisponible' : 'Vision désactivée';
    adminLog('info', null, state.vision);
    if (watch) { state.thinking = false; sendStatus(); return; }
  }
  const r = await fetch(`${API}/api/chat`, {
    method: 'POST', signal: chatAbort.signal, headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: text, session_id: `discord:${settings.voice_channel_id || 'x'}`, mode: 'discord',
      speaker: who, speaker_id: userId, context, present: knownNames().brain,
      spontaneous, frame, missing_frame: !!visual && !frame,
      check_address: !!checkingUser,
    }),
  });
  if (!r.ok || !r.body) throw new Error(`chat ${r.status}`);
  const dec = new TextDecoder();
  let buf = '';
  const lines = new Map();
  for await (const chunk of r.body) {
    if (my !== turn) return;
    buf += dec.decode(chunk, { stream: true });
    const parts = buf.split('\n\n');
    buf = parts.pop();
    for (const raw of parts) {
      let ev = 'message', data = '';
      for (const l of raw.split('\n')) {
        if (l.startsWith('event: ')) ev = l.slice(7).trim();
        else if (l.startsWith('data: ')) data += l.slice(6);
      }
      if (!data) continue;
      const d = JSON.parse(data);
      if (ev === 'skip') {
        checkingUser = null;
        endFollow(userId);
        remember(`${who}: ${text}`);
        adminLog('info', who, 'Relance ignorée · conversation avec une autre personne');
        continue;
      }
      if (ev === 'say') {
        checkingUser = null;
        if (!lines.size) timing?.confirm?.();
        // Une autre personne peut parler pendant la synthèse de cette réponse.
        const first = !lines.size && timing ? { ...timing, say: Date.now() } : null;
        lines.set(d.i, say(d.ja, d.emotion, first));
      }
      else if (ev === 'line') {
        const it = lines.get(d.i);
        if (it && d.fr) { it.fr = d.fr; if (it === current) showSubtitle(it); }
      } else if (ev === 'done') {
        state.thinking = false;
        state.model = d.timing?.model;
        state.usedFrame = !!frame;
        adminLog('said', 'Amadeus', d.reply);
      } else if (ev === 'error') throw new Error(d.message);
    }
  }
  if (my !== turn) return;
  checkingUser = null;
  joining = false;
  state.thinking = false;
  sendStatus();
  flushDeferred();
}

/* voix d'une phrase : la réponse de /api/tts (WAV en flux, ou MP3 de secours) →
   PCM 16 bits mono 48 kHz, disponible par morceaux au fil de la synthèse */
function voiceStream(text, emotion, signal) {
  const st = { chunks: [], done: false, error: null, waiters: [] };
  const wake = () => { for (const w of st.waiters.splice(0)) w(); };
  st.next = () => new Promise((res) => { if (st.chunks.length || st.done) res(); else st.waiters.push(res); });
  (async () => {
    try {
      const r = await fetch(`${API}/api/tts`, {
        method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, emotion }),
      });
      if (!r.ok || !r.body) throw new Error(`voix ${r.status}`);
      if ((r.headers.get('content-type') || '').startsWith('audio/wav')) {
        // voix de Kurisu (GPT-SoVITS) : lue ici, morceau par morceau (voir pcm.mjs)
        const w = wavTo48k((pcm) => { st.chunks.push(pcm); wake(); });
        for await (const ch of r.body) w.push(Buffer.from(ch));
        w.end();
      } else {
        // voix de secours (MP3) : décodée par ffmpeg
        const ff = spawn('ffmpeg', ['-loglevel', 'error', '-i', 'pipe:0', '-f', 's16le', '-ar', '48000', '-ac', '1', 'pipe:1']);
        const closed = new Promise((res) => ff.on('close', res));
        signal.addEventListener('abort', () => { try { ff.kill('SIGKILL'); } catch { /* fini */ } });
        ff.stdin.on('error', () => {});
        ff.stdout.on('data', (c) => { st.chunks.push(c); wake(); });
        for await (const ch of r.body) {
          if (!ff.stdin.write(Buffer.from(ch))) await new Promise((res) => ff.stdin.once('drain', res));
        }
        ff.stdin.end();
        await closed;
      }
    } catch (e) { st.error = e; }
    st.done = true;
    wake();
  })();
  return st;
}

function say(ja, emotion, timing) {
  const abort = new AbortController();
  const item = { ja, emotion, timing, fr: '', abort, voice: voiceStream(ja, emotion, abort.signal) };
  queue.push(item);
  pump().catch(replyFailed);
  return item;
}

let current = null;
let subClear = 0;
function showSubtitle(it) {
  clearTimeout(subClear);
  hubSend({ type: 'subtitle', fr: it.fr || '', ja: it.ja });
}
function clearSubtitle(delay = 1800) {
  clearTimeout(subClear);
  subClear = setTimeout(() => hubSend({ type: 'subtitle', fr: '', ja: '' }), delay);
}
function setSpeaking(on) { state.speaking = on; hubSend({ type: 'speaking', on }); }

async function pump() {
  if (pumping) return;
  pumping = true;
  const my = turn;
  let mouth;
  try {
    while (queue.length && my === turn) {
      const it = queue.shift();
      const v = it.voice;
      current = it;
      hubSend({ type: 'emotion', emotion: it.emotion });
      showSubtitle(it);
      setSpeaking(true);
      const env = [];
      let t0 = 0;
      mouth = setInterval(() => {
        if (!t0) return;
        const k = Math.floor((Date.now() - t0) / 40);
        hubSend({ type: 'mouth', v: Number(Math.min(1, (env[k] || 0) * 5.5).toFixed(3)) });
      }, 40);
      let carry = Buffer.alloc(0);
      const vol = settings.voice_volume;
      for (;;) {
        await v.next();
        if (my !== turn) break;
        const avail = Buffer.concat([carry, ...v.chunks.splice(0)]);
        // Ne pas retenir la fin d'un bloc jusqu'à l'arrivée du suivant.
        if (!t0 && avail.length < 3840 && !v.done) { carry = avail; continue; }
        const n = avail.length - (avail.length % 2);
        carry = avail.subarray(n);
        if (n) {
          const pcm = Buffer.from(avail.subarray(0, n));          // copie alignée
          const s16 = new Int16Array(pcm.buffer, pcm.byteOffset, n >> 1);
          if (vol !== 1) for (let i = 0; i < s16.length; i++) s16[i] = Math.max(-32768, Math.min(32767, Math.round(s16[i] * vol)));
          const { delay, gap } = await page.evaluate((b, first, done) => window.__amadeus.play(b, first, done),
            pcm.toString('base64'), !t0, v.done);
          if (my !== turn) break;
          const start = Date.now() + Math.round(delay * 1000);
          if (gap > 0.02) log(`voix : manque de son pendant ${Math.round(gap * 1000)} ms`);
          if (!t0) {
            t0 = start;
            const timing = it.timing;
            if (timing) {
              measurements.push(latency(timing, t0));
              if (measurements.length > 20) measurements.shift();
              sendStatus();
              const f = (t) => ((t - timing.end) / 1000).toFixed(1);
              log(`délais depuis la fin de la phrase : texte reconnu ${f(timing.stt)} s, 1re phrase du cerveau ${f(timing.say)} s, 1er son ${f(t0)} s`);
            }
          }
          const offset = Math.round((start - t0) / 40);
          for (let i = 0; i < s16.length; i += 1920) {   // enveloppe : 40 ms à 48 kHz
            let acc = 0;
            const end = Math.min(i + 1920, s16.length);
            for (let j = i; j < end; j++) { const s = s16[j] / 32768; acc += s * s; }
            env[offset + i / 1920] = Math.sqrt(acc / (end - i));
          }
        }
        if (v.done && !v.chunks.length) break;
      }
      if (v.error && my === turn) log('voix :', v.error.message);
      // attendre la fin de la lecture dans la page
      while (my === turn) {
        const left = await page.evaluate(() => window.__amadeus.remaining()).catch(() => 0);
        if (left < 0.05) break;
        await sleep(Math.min(200, left * 1000));
      }
      clearInterval(mouth);
      hubSend({ type: 'mouth', v: 0 });
    }
  } finally {
    clearInterval(mouth);
    pumping = false;
    current = null;
    if (!queue.length) {
      setSpeaking(false);
      clearSubtitle();
      if (follow.userId) follow.until = Date.now() + settings.follow_seconds * 1000;
      if (!state.thinking) setTimeout(flushDeferred, 0);
    }
    if (queue.length) pump().catch(replyFailed);
    sendStatus();
  }
}

// ------------------------------------------------------------ réglages et ordres

function onSettings(s) {
  preview = null;
  const before = settings;
  const moved = before && (before.guild_id !== s.guild_id || before.voice_channel_id !== s.voice_channel_id);
  if (moved && !wantVoice) clearConversation();
  if (before && (before.wake_wait_seconds !== s.wake_wait_seconds || String(before.wake_words) !== String(s.wake_words))) wake.clear();
  if (before && (before.reply_mode !== s.reply_mode || before.follow_seconds !== s.follow_seconds)) {
    if (follow.userId) endFollow(follow.userId);
  }
  if (s.context_lines === 0) recent.length = 0;
  if (before && ruleKey(before) !== ruleKey(s)) {
    strikes = new Map();
    toAmadeus.clear();
  }
  if (!s.spontaneous) {
    clearTimeout(joinTimer);
    if (joining) interrupt();
  }
  if (!s.vision_enabled) state.vision = '';
  if (before && s.spontaneous_delay !== before.spontaneous_delay) clearTimeout(joinTimer);
  settings = s;
  page?.evaluate((v) => { if (window.__amadeus) window.__amadeus.endSilence = v; }, s.end_silence_s).catch(() => {});
  if (moved && wantVoice) {
    leaveVoice().catch(() => {});      // la boucle d'entretien rejoindra le nouveau salon
  }
}

async function onCommand(m) {
  if (m.action === 'join') wantVoice = true;
  else if (m.action === 'leave') { wantVoice = false; await leaveVoice(); }
  else if (m.action === 'stop') interrupt();
  else if (m.action === 'forget') { clearConversation(); interrupt(); }
  else if (m.action === 'watch' && settings.vision_enabled && !busy()) {
    await reply('dashboard', 'Moi', 'Décris brièvement ce que tu vois sur le stream.', null, { watch: m.user }).catch(replyFailed);
  }
  else if (m.action === 'say' && m.text) {
    if (busy()) interrupt();
    await reply('dashboard', settings.owner_name || 'Moi', m.text).catch(replyFailed);
  }
}

// ------------------------------------------------------------ démarrage

async function main() {
  if (!TOKEN) { log('DISCORD_USER_TOKEN manquant dans discord-bot/.env'); process.exit(1); }
  connectHub();
  for (let i = 0; i < 50 && !settings; i++) await sleep(200);
  await new Promise((res) => { client.once('ready', res); client.login(TOKEN); });
  log(`Compte : ${client.user.globalName || client.user.username} (pseudos, salons, modération)`);
  await launch();
  state.ready = true;
  log('Discord connecté en arrière-plan.');
  wantVoice = !!settings?.auto_join;
  keepAlive();
  sendStatus();
}

process.on('unhandledRejection', (e) => log('erreur :', e?.message || e));
main().catch((e) => { log('Arrêt :', e.message); process.exit(1); });
