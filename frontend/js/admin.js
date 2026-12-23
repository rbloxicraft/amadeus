import { assess, offense } from './moderation.mjs?v=2';
/* Page de configuration d'Amadeus sur Discord : état, commandes, réglages (enregistrés à chaque
   changement), journal en direct, mémoire. Réservée à ce PC (127.0.0.1). */
const $ = (s) => document.querySelector(s);
const form = $('#settings');
let settings = null;
let status = null;
let logSize = 0;

function toast(msg, ms = 4000) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), ms);
}

async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || `erreur ${r.status}`);
  return r.status === 204 ? null : r.json();
}

/* ───────── réglages ───────── */

function fillSelect(sel, items, value, empty) {
  sel.replaceChildren(...[empty ? [ '', empty ] : null, ...items].filter(Boolean).map(([v, label]) => {
    const o = document.createElement('option');
    o.value = v; o.textContent = label;
    return o;
  }));
  if (value && ![...sel.options].some((o) => o.value === value)) {
    const o = document.createElement('option');
    o.value = value; o.textContent = `(${value})`;
    sel.appendChild(o);
  }
  sel.value = value || '';
}

function refreshPlaces() {
  const guilds = status?.guilds || [];
  fillSelect($('#guild'), guilds.map((g) => [g.id, g.name]), settings.guild_id, guilds.length ? '— choisir —' : 'lance Amadeus pour voir tes serveurs');
  const g = guilds.find((x) => x.id === settings.guild_id);
  fillSelect($('#channel'), (g?.voice || []).map((c) => [c.id, c.name]), settings.voice_channel_id, '— choisir —');
  const people = new Map((status?.members || []).map((m) => [m.id, m.name]));
  if (settings.owner_id && !people.has(settings.owner_id)) people.set(settings.owner_id, settings.owner_name || settings.owner_id);
  fillSelect($('#owner'), [...people], settings.owner_id, '— personne —');
}

function render() {
  for (const el of form.elements) {
    if (!el.name || !(el.name in settings)) continue;
    const v = settings[el.name];
    if (el.type === 'checkbox') el.checked = !!v;
    else if (Array.isArray(v)) el.value = v.join(el.name === 'ban_words' ? '\n' : ', ');
    else el.value = v;
  }
  form.elements.resolution.value = `${settings.stream_width}x${settings.stream_height}`;
  refreshPlaces();
  showVolume();
  if (!('strike_limit' in settings)) {
    rules.disabled = true;
    $('#rule-summary').textContent = 'Relance Amadeus pour utiliser les nouvelles règles.';
  } else updateRules();
}

let saveTimer = 0;
let saves = Promise.resolve();
function save(changes) {
  saves = saves.then(() => writeSettings(changes));
  return saves;
}
async function writeSettings(changes) {
  try {
    settings = await api('/api/discord/settings', { method: 'PUT', body: JSON.stringify(changes) });
    $('#saved').textContent = 'Enregistré';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { $('#saved').textContent = ''; }, 1500);
    if ('guild_id' in changes || 'voice_channel_id' in changes || 'owner_id' in changes) refreshPlaces();
    return true;
  } catch (e) {
    toast('Échec de l’enregistrement. ' + e.message);
    return false;
  }
}

form.addEventListener('change', (e) => {
  const el = e.target;
  if (!el.name || rules.contains(el) || !el.reportValidity()) return;
  if (el.name === 'resolution') {
    const [w, h] = el.value.split('x').map(Number);
    return save({ stream_width: w, stream_height: h });
  }
  const changes = { [el.name]: el.type === 'checkbox' ? el.checked : el.value };
  if (el.name === 'guild_id') changes.voice_channel_id = '';
  if (el.name === 'owner_id') changes.owner_name = el.selectedOptions[0]?.textContent || '';
  save(changes);
});
form.addEventListener('submit', (e) => e.preventDefault());

const rules = $('#moderation');
const panels = [...document.querySelectorAll('#categories button')];
const fields = [...rules.querySelectorAll('[name]')];
const input = name => rules.querySelector('[name="' + name + '"]');
const whisper = $('#whisper');
const applyWhisper = $('#whisper-apply');
const note = $('#whisper-note');
let modelInfo, switching = false, reading = false, modelError = '';

function describeModel() {
  const item = modelInfo?.options.find(o => o.id === whisper.value);
  const busyModel = switching || modelInfo?.switching;
  const active = modelInfo?.model === whisper.value;
  whisper.disabled = !!busyModel || !modelInfo;
  applyWhisper.disabled = whisper.disabled || active || !item;
  applyWhisper.textContent = busyModel ? 'Chargement…' : active ? 'Actif' : item?.cached ? 'Charger' : 'Télécharger et charger';
  note.classList.toggle('failed', !!modelError);
  note.textContent = modelError || (busyModel ? 'Changement en cours. Le premier téléchargement peut prendre plusieurs minutes.'
    : !item?.cached && !active ? 'Téléchargement depuis Hugging Face au premier chargement. Le choix reste enregistré pour Discord.'
    : 'Large V3 privilégie la précision, Turbo la rapidité. Small libère davantage de mémoire vidéo.');
}

async function refreshModel() {
  if (reading || switching || $('#voix').hidden || document.hidden) return;
  reading = true;
  try {
    const info = await api('/api/discord/whisper');
    if (switching) return;
    if (!modelInfo || modelInfo.model !== info.model || JSON.stringify(info.options) !== JSON.stringify(modelInfo.options)) {
      fillSelect(whisper, info.options.map(o => [o.id, o.label + (o.cached ? '' : ' (à télécharger)')]), info.model);
    }
    modelInfo = info;
    const device = info.device === 'cuda' ? 'GPU' : info.device === 'cpu' ? 'CPU' : 'initialisation';
    $('#whisper-current').textContent = 'Whisper ' + info.model + ' · ' + device;
    $('#vram').hidden = !info.vram;
    if (info.vram) {
      const { used, total } = info.vram;
      const gib = n => (n / 1024).toFixed(1).replace('.', ',');
      $('#vram-meter').max = total;
      $('#vram-meter').high = total * 0.9;
      $('#vram-meter').value = used;
      $('#vram-label').textContent = 'VRAM libre · ' + gib(total - used) + ' sur ' + gib(total) + ' Gio (tout le PC)';
    }
    describeModel();
  } catch {
    $('#whisper-current').textContent = 'État de Whisper indisponible';
  } finally { reading = false; }
}

whisper.onchange = () => { modelError = ''; describeModel(); };
applyWhisper.onclick = async () => {
  switching = true;
  modelError = '';
  describeModel();
  try {
    modelInfo = await api('/api/discord/whisper', { method: 'PUT', body: JSON.stringify({ model: whisper.value }) });
    toast('Whisper ' + modelInfo.model + ' chargé.');
    modelInfo = null;
  } catch (e) { modelError = e.message; }
  finally {
    switching = false;
    describeModel();
    await refreshModel();
  }
};
setInterval(refreshModel, 6000);

function showPanel(id) {
  for (const button of panels) {
    const active = button.dataset.panel === id;
    button.setAttribute('aria-current', String(active));
    button.setAttribute('aria-controls', button.dataset.panel);
    document.getElementById(button.dataset.panel).hidden = !active;
  }
  if (id === 'voix') refreshModel();
}
for (const button of panels) {
  button.onclick = () => {
    showPanel(button.dataset.panel);
    sessionStorage.setItem('discord-panel', button.dataset.panel);
  };
}
const remembered = sessionStorage.getItem('discord-panel');
showPanel(panels.some(b => b.dataset.panel === remembered) ? remembered : 'salon');

function showVolume() {
  $('#volume').textContent = Math.round(form.elements.voice_volume.value * 100) + ' %';
}
form.elements.voice_volume.oninput = showVolume;

let simulation = null;
function resetTest() {
  simulation = null;
  $('#test-result').textContent = '';
}
function duration(seconds) {
  return seconds % 3600 === 0 ? seconds / 3600 + ' h'
    : seconds % 60 === 0 ? seconds / 60 + ' min' : seconds + ' s';
}
function actionLabel(action, seconds) {
  if (action === 'mute') return 'micro coupé pendant ' + duration(seconds);
  if (action === 'disconnect') return 'déconnexion du vocal';
  return 'journal uniquement';
}
function draft() {
  const values = {};
  for (const el of fields) {
    if (el.name === 'ban_words') {
      values.ban_words = [...new Set(el.value.split(/[,\n]/).map(w => w.trim()).filter(Boolean))];
    } else if (el.type === 'checkbox') values[el.name] = el.checked;
    else if (el.type === 'number') values[el.name] = el.disabled ? settings[el.name] : el.valueAsNumber;
    else values[el.name] = el.value;
  }
  return values;
}
function toggleField(name, visible) {
  const el = input(name);
  el.disabled = !visible;
  el.closest('label').hidden = !visible;
}
function updateRules() {
  resetTest();
  const repeat = input('repeat_action').value !== 'off';
  toggleField('strike_mute_s', input('strike_action').value === 'mute');
  toggleField('repeat_limit', repeat);
  toggleField('repeat_window_s', repeat);
  toggleField('mute_seconds', input('repeat_action').value === 'mute');
  const cfg = draft();
  const n = cfg.ban_words.length;
  $('#word-count').textContent = n + (n > 1 ? ' termes' : ' terme') + ' · Sépare les entrées par une virgule ou un retour à la ligne.';
  const changed = fields.some(el => JSON.stringify(cfg[el.name]) !== JSON.stringify(settings[el.name]));
  $('#rules-state').textContent = changed ? 'Modifications en attente' : '';
  $('#rules-state').classList.toggle('dirty', changed);
  $('#undo-rules').disabled = $('#apply-rules').disabled = !changed;
  $('#categories [data-panel="moderation"]').classList.toggle('dirty', changed);
  const summary = $('#rule-summary');
  const warning = $('#jab-warning');
  warning.hidden = !(cfg.moderation && cfg.moderate_jabs && cfg.strike_limit === 1 && cfg.strike_action !== 'log');
  warning.textContent = warning.hidden ? '' : 'Dès la première pique, ' + actionLabel(cfg.strike_action, cfg.strike_mute_s) + '.';
  if (!cfg.moderation) {
    summary.textContent = 'Modération désactivée. Amadeus continue d’éviter les mots de la liste dans ses réponses.';
  } else if (fields.some(el => !el.validity.valid && !el.disabled)) {
    summary.textContent = 'Vérifie les valeurs des seuils et des durées.';
  } else if (!n && !cfg.moderate_insults && !cfg.moderate_jabs) {
    summary.textContent = 'Aucun déclencheur actif. Ajoute un mot ou active les insultes ou les piques.';
  } else {
    const strikes = count => count + (count > 1 ? ' infractions' : ' infraction');
    summary.textContent = strikes(cfg.strike_limit) + ' en ' + duration(cfg.strike_window_s) +
      ' → ' + actionLabel(cfg.strike_action, cfg.strike_mute_s) + '. ' +
      (repeat ? 'Puis ' + strikes(cfg.repeat_limit) + ' dans les ' + duration(cfg.repeat_window_s) +
        ' après chaque action → ' + actionLabel(cfg.repeat_action, cfg.mute_seconds) + '.'
        : 'Le compteur repart de zéro après chaque action.');
  }
}
function restoreRules() {
  for (const el of fields) {
    const value = settings[el.name];
    if (el.type === 'checkbox') el.checked = value;
    else el.value = Array.isArray(value) ? value.join('\n') : value;
  }
  updateRules();
}
rules.addEventListener('input', e => { if (e.target.name && settings) updateRules(); });
$('#undo-rules').onclick = restoreRules;
$('#apply-rules').onclick = async () => {
  if (!fields.every(el => el.reportValidity())) return;
  const changes = draft();
  rules.disabled = true;
  const ok = await save(changes);
  rules.disabled = false;
  if (ok) {
    restoreRules();
    $('#rules-state').textContent = 'Règles enregistrées';
  }
};
$('#reset-test').onclick = () => {
  resetTest();
  $('#sample').value = '';
  $('#sample').focus();
};
$('#sample').onkeydown = e => {
  if (e.key === 'Enter') { e.preventDefault(); $('#simulate').click(); }
};
$('#simulate').onclick = () => {
  if (!fields.every(el => el.reportValidity())) return;
  const cfg = draft();
  const text = $('#sample').value.trim();
  const output = $('#test-result');
  if (!text) return $('#sample').focus();
  if (!cfg.moderation) { output.textContent = 'Modération désactivée.'; return; }
  const hit = offense(text, { ...cfg, wake_words: settings.wake_words }, true);
  if (!hit) { output.textContent = 'Aucune infraction détectée localement.'; return; }
  const result = assess(simulation, hit.count, Date.now(), cfg);
  simulation = result.next;
  output.textContent = hit.reason + ' · ' + (result.repeat ? 'Récidive' : 'Premier seuil')
    + ' ' + result.total + '/' + result.limit + ' · '
    + (result.action ? actionLabel(result.action, result.duration) : 'aucune sanction');
};

/* cerveau du mode Discord */
async function loadBrain() {
  const b = await api('/api/brain');
  fillSelect($('#brain'), b.options.filter((o) => o.configured).map((o) => [o.id, `${o.label} — ${o.detail}`]), b.current);
  $('#brain').onchange = async (e) => {
    try { await api('/api/brain', { method: 'PUT', body: JSON.stringify({ brain: e.target.value }) }); toast('Cerveau changé.'); }
    catch (err) { toast('Cerveau : ' + err.message); }
  };
}

/* ───────── état + journal ───────── */

const power = $('#power');
let changing = false, revision = 0;
function showPower(info) {
  power.hidden = !info;
  if (!info) return;
  const { phase, message } = info;
  const stop = ['starting', 'running', 'stopping'].includes(phase);
  power.dataset.action = stop ? 'stop' : 'start';
  power.className = stop ? 'danger' : 'primary';
  power.disabled = changing || phase === 'stopping';
  $('#power span').textContent = phase === 'starting' ? 'Annuler le lancement'
    : phase === 'stopping' ? 'Arrêt…' : stop ? 'Arrêter Amadeus' : 'Lancer Amadeus';
  if (phase !== 'running') {
    $('#conn').className = 'pill ' + (phase === 'error' ? 'off' : stop ? 'busy' : '');
    $('#conn').textContent = message || 'À l’arrêt';
  }
}
power.onclick = async () => {
  if (changing || power.disabled) return;
  changing = power.disabled = true;
  revision++;
  try {
    await saves;
    const info = await api('/api/discord/power', {
      method: 'POST', body: JSON.stringify({ action: power.dataset.action }),
    });
    changing = false;
    showPower(info);
  } catch (e) {
    toast(e.message);
    changing = power.disabled = false;
  } finally { revision++; }
};

function renderStatus(s) {
  const bot = s.bot_connected && (!s.power || s.power.phase === 'running');
  status = s.status || {};
  showPerformance(status);
  const model = status.performance?.model;
  $('#perf-model').textContent = !model ? '' : 'Dernière réponse · ' + model +
    (status.performance.vision ? ' · vision' : model !== s.preferred_model ? ' · relais de ' + s.preferred_model : '');
  showStreams(s.vision_model);
  const roster = JSON.stringify([settings?.guild_id, status.members?.map(m => [m.id, m.name])]);
  if (roster !== rosterKey && !editing) {
    rosterKey = roster;
    loadPeople().catch(e => { rosterKey = ''; toast(e.message); });
  }
  $('#conn').textContent = bot ? (status.connected ? (status.streaming ? 'En vocal · en direct' : 'En vocal') : 'Lancée, hors vocal') : 'Amadeus non lancée';
  $('#conn').className = 'pill ' + (bot ? 'on' : 'off');
  showPower(s.power);
  $('#say-input').disabled = $('#say-form button').disabled = !bot;
  $('#st-user').textContent = status.user || '—';
  $('#st-where').textContent = status.channel ? `${status.channel} (${status.guild})` : 'pas dans un vocal';
  $('#st-members').textContent = (status.members || []).map((m) => m.name).join(', ') || '—';
  $('#st-activity').textContent = !bot ? '—'
    : status.speaking ? 'parle' : status.thinking ? 'réfléchit…' : status.connected ? 'écoute' : 'en attente';
  $('#btn-join').disabled = !bot || !!status.connected;
  $('#btn-leave').disabled = !bot || !status.connected;
  $('#btn-stream').disabled = !bot || !status.connected;
  $('#btn-stream').textContent = settings?.stream_enabled ? 'Arrêter le stream' : 'Lancer le stream';
  $('#btn-stop').disabled = !bot || !(status.speaking || status.thinking);
  if (s.log_size < logSize) $('#log').replaceChildren();   // backend relancé : journal repris de zéro
  for (const entry of s.log) addLog(entry);
  logSize = s.log_size;
  filterLog();
}

function filterLog() {
  const box = $('#log');
  const filter = $('#log-filter').value;
  box.dataset.filter = filter;
  const empty = $('#log-empty');
  empty.textContent = filter === 'all' ? 'En attente de voix…' : 'Aucune entrée pour ce filtre.';
  empty.hidden = box.scrollHeight > 0;
}
$('#log-filter').onchange = () => {
  filterLog();
  $('#log').scrollTop = $('#log').scrollHeight;
};

function addLog(e) {
  const li = document.createElement('li');
  li.className = e.kind + (/\((sans réponse|en attente de la suite|autre interlocuteur|simple mention)\)$/.test(e.text) ? ' muted' : '');
  const time = document.createElement('span');
  time.className = 'time';
  time.textContent = new Date(e.t).toLocaleTimeString('fr-FR');
  li.appendChild(time);
  if (e.who) {
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = e.who;
    li.appendChild(who);
  }
  li.appendChild(document.createTextNode(e.text || ''));
  const box = $('#log');
  const atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
  box.appendChild(li);
  while (box.children.length > 300) box.firstChild.remove();
  if (atBottom) box.scrollTop = box.scrollHeight;
}

/* serveurs, salons, présents : listes remplies dès qu'elles changent. Avant, une seule
   fois : si la page s'ouvrait pendant le démarrage d'Amadeus (liste encore vide), les
   menus restaient sur des identifiants bruts. */
let placesKey = '';
async function poll() {
  const before = revision;
  try {
    const data = await api(`/api/discord/status?since=${logSize}`);
    if (changing || before !== revision) return;
    renderStatus(data);
    const key = JSON.stringify([status.guilds || [], (status.members || []).map((m) => m.id)]);
    const choosing = ['guild', 'channel', 'owner'].includes(document.activeElement?.id);
    if (key !== placesKey && !choosing && settings) { refreshPlaces(); placesKey = key; }
  } catch {
    $('#conn').textContent = 'Serveur indisponible';
    $('#conn').className = 'pill off';
    power.disabled = true;
  } finally { setTimeout(poll, $('#conn').classList.contains('busy') ? 500 : 1500); }
}

async function command(action, extra = {}) {
  try { await api('/api/discord/command', { method: 'POST', body: JSON.stringify({ action, ...extra }) }); }
  catch (e) { toast(e.message); }
}
$('#btn-join').onclick = () => command('join');
$('#btn-leave').onclick = () => command('leave');
/* le stream suit le réglage : Amadeus le lance ou l'arrête d'elle-même (≤ 3 s) */
$('#btn-stream').onclick = async () => {
  await save({ stream_enabled: !settings.stream_enabled });
  form.elements.stream_enabled.checked = settings.stream_enabled;
};
$('#btn-stop').onclick = () => command('stop');
$('#say-form').onsubmit = (e) => {
  e.preventDefault();
  const t = $('#say-input').value.trim();
  if (!t) return;
  command('say', { text: t });
  $('#say-input').value = '';
};

/* ───────── mémoire (séparée du navigateur) ───────── */

const member = $('#member');
let cards = {}, rosterKey = '', cardGuild = '', editing = false, peopleRequest = 0;
async function loadPeople() {
  const request = ++peopleRequest;
  const data = await api('/api/discord/members');
  if (request !== peopleRequest) return;
  cardGuild = data.guild;
  cards = data.members;
  for (const person of status?.members || []) {
    if (cardGuild === settings.guild_id) cards[person.id] = { ...cards[person.id], name: person.name };
  }
  const options = Object.entries(cards).map(([id, card]) => [id, card.name + ' · ' + id.slice(-5)]);
  fillSelect(member, options, cards[member.value] ? member.value : options[0]?.[0], options.length ? null : 'Aucun membre');
  displayCard();
}
function showBond() {
  const score = Number($('#bond').value);
  $('#bond-label').textContent = (score > 0 ? '+' : '') + score + ' · ' +
    (score >= 10 ? 'Complice' : score <= -10 ? 'Réservée' : 'Naturelle');
}
function displayCard() {
  editing = false;
  const card = cards[member.value];
  $('#member-fields').hidden = !card;
  $('#member-info').textContent = card ? (card.turns || 0) + ' échange(s) · ' + member.value : 'Les fiches apparaîtront en vocal.';
  $('#bond').value = card?.affinity || 0;
  $('#notes').value = card?.notes || '';
  $('#facts').value = (card?.facts || []).join('\n');
  showBond();
}
member.onchange = displayCard;
$('#member-fields').oninput = () => { editing = true; peopleRequest++; showBond(); };
$('#neutral').onclick = () => { $('#bond').value = 0; $('#member-fields').oninput(); };
$('#refresh-people').onclick = () => loadPeople().catch(e => toast(e.message));
$('#save-member').onclick = async () => {
  const id = member.value;
  const data = { guild: cardGuild, name: cards[id].name, affinity: Number($('#bond').value),
    facts: $('#facts').value.split('\n').map(s => s.trim()).filter(Boolean), notes: $('#notes').value.trim() };
  try {
    await api('/api/discord/members/' + id, { method: 'PUT', body: JSON.stringify(data) });
    await loadPeople();
    toast('Fiche enregistrée.');
  } catch (e) { toast(e.message); }
};

function showPerformance(s) {
  const seconds = ms => (ms / 1000).toFixed(2).replace('.', ',') + ' s';
  const p = s.performance;
  const samples = p?.measurements || [];
  const last = samples.at(-1);
  $('#perf-total').textContent = last ? seconds(last.total) : '—';
  $('#perf-caption').textContent = last ? 'Fin de parole → premier son · Moyenne des ' + samples.length +
    ' dernières réponses ' + seconds(samples.reduce((sum, item) => sum + item.total, 0) / samples.length)
    : 'En attente d’une réponse en vocal.';
  $('#perf-audio').textContent = p ? (s.audio?.tracks || 0) + ' pistes · ' + p.queued +
    ' en attente · ' + p.dropped + ' phrases abandonnées' : '';
  const bars = $('#perf-bars');
  bars.replaceChildren();
  if (!last) return;
  for (const [k, label] of Object.entries({ wait: 'Silence et file', stt: 'Transcription', brain: 'Réflexion', voice: 'Synthèse' })) {
    const row = document.createElement('div'), bar = document.createElement('progress'), time = document.createElement('span');
    bar.max = Math.max(last.total, 1);
    bar.value = last[k];
    bar.setAttribute('aria-label', label);
    time.textContent = seconds(last[k]);
    row.append(label, bar, time);
    bars.append(row);
  }
}

let streamKey = '';
function showStreams(model) {
  const options = (status.members || []).filter(m => m.streaming).map(m => [m.id, m.name]);
  const sel = $('#watch-user');
  const key = JSON.stringify(options);
  if (streamKey !== key) {
    streamKey = key;
    fillSelect(sel, options, options.some(([id]) => id === sel.value) ? sel.value : options[0]?.[0],
      options.length ? null : 'Aucun partage disponible');
  }
  $('#vision-help').textContent = 'Avec l’accord du membre, une image et la question sont envoyées à ' +
    (model || 'ton fournisseur principal') + ' pour une réponse en vocal. Le membre peut dire « Amadeus, regarde mon stream ». Sans vidéo ouverte, l’aperçu Discord peut être décalé.';
  $('#vision-status').textContent = status.vision || '';
  $('#watch').disabled = !settings.vision_enabled || !options.length || status.thinking || status.speaking;
}
$('#watch').onclick = () => command('watch', { user: $('#watch-user').value });

async function loadMemory() {
  const m = await api('/api/memory');
  $('#memory').value = m.profile || '';
  $('#mem-count').textContent = `${m.exchanges} échange${m.exchanges > 1 ? 's' : ''}`;
}
$('#mem-save').onclick = async () => {
  const v = $('#memory').value.trim();
  if (!v) return toast('Texte vide : pour repartir de zéro, utilise « Tout effacer ».');
  try { await api('/api/memory', { method: 'PUT', body: JSON.stringify({ profile: v }) }); toast('Mémoire enregistrée.'); }
  catch (e) { toast(e.message); }
};
$('#mem-clean').onclick = async () => {
  if (!confirm('Effacer les échanges et le résumé du serveur ? Seule la fiche KURISU enregistrée sera conservée.')) return;
  try {
    await api('/api/memory?keep_persona=true', { method: 'DELETE' });
    await loadMemory();
    await loadPeople();
    toast('Échanges oubliés. Personnalité conservée.');
  } catch (e) { toast(e.message); }
};
$('#mem-wipe').onclick = async () => {
  if (!confirm('Effacer toute sa mémoire du serveur ? Impossible d\'annuler.')) return;
  try { await api('/api/memory', { method: 'DELETE' }); await loadMemory(); await loadPeople(); toast('Mémoire effacée.'); }
  catch (e) { toast(e.message); }
};

/* aperçu : la scène (1280×720) réduite à la largeur du cadre */
function fitPreview() {
  const frame = $('.preview .frame');
  $('#preview').style.transform = `scale(${frame.clientWidth / 1280})`;
}
new ResizeObserver(fitPreview).observe($('.preview .frame'));

(async () => {
  settings = await api('/api/discord/settings');
  render();
  loadBrain().catch(() => {});
  loadMemory().catch(() => {});
  poll();
})();
