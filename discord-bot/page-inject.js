/* Injecté dans la page Discord (compte Amadeus) AVANT ses propres scripts.
   - Micro virtuel : getUserMedia(audio) renvoie un flux alimenté par la voix de Kurisu,
     que le programme Node pousse par morceaux (window.__amadeus.play).
   - Écoute : chaque son entrant (un par participant, déjà déchiffré par Discord) est
     découpé en phrases (détection de voix simple) et envoyé à Node
     (window.__amadeusHeard), avec l'identifiant Discord de la personne.
   - Qui parle : les messages « speaking » de la passerelle vocale donnent la
     correspondance SSRC (numéro du flux audio) → utilisateur. */
(() => {
  if (window.__amadeus) return;
  const A = (window.__amadeus = { ssrcUser: new Map(), tracks: 0, log: [], endSilence: 0.5 });
  const note = (m) => { A.log.push(`${new Date().toISOString().slice(11, 19)} ${m}`); A.log.splice(0, Math.max(0, A.log.length - 50)); };

  // ---------------------------------------------------------------- micro virtuel
  let out = null, dest = null, playhead = 0, sources = [], lead = 0.11;
  function outCtx() {
    if (!out) {
      out = new AudioContext({ sampleRate: 48000 });
      dest = out.createMediaStreamDestination();
      // un souffle inaudible en continu : le micro n'est jamais « vide » (Discord coupe
      // les entrées muettes trop longtemps)
      const g = out.createGain(); g.gain.value = 0.0001;
      const o = out.createOscillator(); o.frequency.value = 50; o.connect(g); g.connect(dest); o.start();
    }
    if (out.state === 'suspended') out.resume();
    return out;
  }
  /* b64 : PCM 16 bits mono 48 kHz ; first : 1er morceau d'une phrase (le silence avant
     n'est pas un retard). Renvoie le délai (s) avant que ce morceau commence. */
  A.play = (b64, first, complete) => {
    const ctx = outCtx();
    const bin = atob(b64);
    const n = bin.length >> 1;
    const buf = ctx.createBuffer(1, n, 48000);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) {
      let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8);
      if (v >= 32768) v -= 65536;
      ch[i] = v / 32768;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(dest);
    // L'avance ne s'applique qu'au démarrage. Repartir de « maintenant + avance »
    // à chaque bloc insérait des silences même si le bloc arrivait à temps.
    const now = ctx.currentTime;
    const gap = !first && playhead ? Math.max(0, now - playhead) : 0;
    const t = Math.max(playhead, now + (first && !complete ? lead : 0.006));
    if (gap) lead = Math.min(0.2, lead + gap);
    else if (first && !complete) lead = Math.max(0.09, lead - 0.01);
    src.start(t);
    playhead = t + buf.duration;
    sources.push(src);
    src.onended = () => { sources = sources.filter((s) => s !== src); };
    return { delay: t - now, gap };
  };
  A.stop = () => {
    for (const s of sources) { try { s.stop(); } catch { /* déjà fini */ } }
    sources = [];
    playhead = 0;
  };
  A.remaining = () => (out ? Math.max(0, playhead - out.currentTime) : 0);

  const md = navigator.mediaDevices;
  const realGum = md.getUserMedia.bind(md);
  md.getUserMedia = async (c) => {
    if (c && c.audio && !c.video) {
      outCtx();
      note('micro virtuel fourni à Discord');
      return new MediaStream([dest.stream.getAudioTracks()[0].clone()]);
    }
    return realGum(c);
  };

  // ---------------------------------------------------------------- qui parle (SSRC → utilisateur)
  const RealWS = window.WebSocket;
  function HookedWS(url, protocols) {
    const ws = protocols === undefined ? new RealWS(url) : new RealWS(url, protocols);
    if (/discord\.media/.test(String(url))) {
      note(`passerelle vocale : ${String(url).slice(0, 60)}`);
      ws.addEventListener('message', (e) => {
        if (typeof e.data !== 'string') return;
        try {
          const m = JSON.parse(e.data);
          if (m.op === 5 && m.d && m.d.ssrc) A.ssrcUser.set(m.d.ssrc, m.d.user_id);
        } catch { /* message binaire ou non JSON */ }
      });
    }
    return ws;
  }
  HookedWS.prototype = RealWS.prototype;
  for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) HookedWS[k] = RealWS[k];
  window.WebSocket = HookedWS;

  // ---------------------------------------------------------------- écoute de chaque participant
  let cap = null, lastFrame = 0, phraseId = 0;
  A.audioState = () => {
    for (const ctx of [cap, out]) {
      if (ctx?.state === 'suspended') ctx.resume().catch(() => {});
    }
    return {
      tracks: A.tracks, input: cap?.state, output: out?.state,
      lastFrameMs: lastFrame ? Math.round(performance.now() - lastFrame) : null,
    };
  };
  const THRESH = 0.012;           // niveau considéré comme de la voix
  function capture(receiver, track) {
    cap = cap || new AudioContext({ sampleRate: 48000 });
    if (cap.state === 'suspended') cap.resume();
    A.tracks++;
    // Chromium : un son WebRTC distant ne circule dans WebAudio que s'il est aussi
    // rattaché à un élément média (muet ici)
    const el = new Audio();
    el.muted = true;
    el.srcObject = new MediaStream([track]);
    el.play().catch(() => {});
    const src = cap.createMediaStreamSource(new MediaStream([track]));
    const proc = cap.createScriptProcessor(2048, 1, 1);      // blocs de 43 ms
    const st = { on: false, chunks: [], loud: 0, quiet: 0, len: 0 };
    let preview = null, attempted = false, silence = 0;
    proc.onaudioprocess = (ev) => {
      lastFrame = performance.now();
      const x = ev.inputBuffer.getChannelData(0);
      let s = 0;
      for (let i = 0; i < x.length; i++) s += x[i] * x[i];
      const rms = Math.sqrt(s / x.length);
      const dur = x.length / 48000;
      if (rms > THRESH) { A.lastVoice = performance.now(); st.loud += dur; st.quiet = 0; } else { st.quiet += dur; }
      if (!st.on && st.loud >= 0.15) {
        st.on = true;
        window.__amadeusActivity?.();
      }
      if (!st.on && st.quiet > 0.4) st.loud = 0;
      // Garder les 170 ms qui précèdent la voix, y compris les syllabes faibles.
      // Un bruit isolé finit ainsi par sortir du tampon avant la phrase suivante.
      st.chunks.push(new Float32Array(x));
      if (!st.loud && st.chunks.length > 4) st.chunks = st.chunks.slice(-4);
      st.len = st.chunks.length * dur;
      if (!st.on) return;
      // Une syllabe même faible invalide la transcription anticipée. Une seule
      // tentative par phrase, jamais plus de 320 ms avant la fin prévue.
      silence = rms <= 0.003 ? silence + dur : 0;
      if (!silence) preview = null;
      if (st.quiet >= A.endSilence || st.len > 25) {
        send(false, 0);
        preview = null;
        attempted = false;
        silence = 0;
        Object.assign(st, { on: false, chunks: [], loud: 0, quiet: 0, len: 0 });
      } else if (!attempted && silence >= 0.2 &&
                 A.endSilence - st.quiet >= 0.12 && A.endSilence - st.quiet <= 0.32) {
        attempted = true;
        preview = `${performance.timeOrigin}:${++phraseId}`;
        send(true, Math.ceil((A.endSilence - st.quiet) / dur) * x.length);
      }
    };
    function send(early, padding) {
      const chunks = st.chunks;
      let ssrc = null;
      try { ssrc = receiver.getSynchronizationSources()[0]?.source ?? null; } catch { /* rien */ }
      const user = ssrc != null ? A.ssrcUser.get(ssrc) || null : null;
      if (early && !user) return;
      // 48 kHz → 16 kHz (moyenne de 3 échantillons), PCM 16 bits
      const total = chunks.reduce((n, c) => n + c.length, 0);
      // Même durée de silence pour Whisper et son filtre de voix.
      const pcm = new Int16Array(Math.floor((total + padding) / 3));
      let k = 0, acc = 0, cnt = 0;
      for (const c of chunks) for (let i = 0; i < c.length; i++) {
        acc += c[i]; cnt++;
        if (cnt === 3) { pcm[k++] = Math.max(-32768, Math.min(32767, Math.round((acc / 3) * 32767))); acc = 0; cnt = 0; }
      }
      const bytes = new Uint8Array(pcm.buffer);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      window.__amadeusHeard?.(user, ssrc, btoa(bin), pcm.length / 16000, preview, early);
    }
    src.connect(proc);
    proc.connect(cap.destination);   // nécessaire pour que le traitement tourne (sortie coupée)
    track.addEventListener('ended', () => {
      try { proc.disconnect(); src.disconnect(); } catch { /* déjà fait */ }
      el.srcObject = null;
      A.tracks--;
    });
  }

  // Limiter la capture aux pistes vidéo distantes reçues par WebRTC.
  const remote = new Set();
  A.frame = () => {
    const live = [...remote].filter(t => !t.muted && t.readyState === 'live');
    if (live.length !== 1) return null;
    const video = [...document.querySelectorAll('video')].find(v =>
      v.srcObject?.getVideoTracks?.().includes(live[0]) && !v.paused && v.readyState >= 2 && v.videoWidth);
    if (!video) return null;
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1152 / video.videoWidth, 720 / video.videoHeight);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.8);
  };

  const RealPC = window.RTCPeerConnection;
  function HookedPC(...args) {
    const pc = new RealPC(...args);
    note('connexion WebRTC créée');
    pc.addEventListener('track', (e) => {
      if (e.track.kind === 'video') {
        remote.add(e.track);
        e.track.addEventListener('ended', () => remote.delete(e.track));
      }
      if (e.track.kind === 'audio') capture(e.receiver, e.track);
    });
    return pc;
  }
  HookedPC.prototype = RealPC.prototype;
  Object.setPrototypeOf(HookedPC, RealPC);
  window.RTCPeerConnection = HookedPC;
})();
