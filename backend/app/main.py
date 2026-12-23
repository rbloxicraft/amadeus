"""Amadeus — serveur principal FastAPI.

Sert le frontend et expose l'API :
  POST /api/chat     → SSE : meta / say / token / line / done / error
  POST /api/tts      → audio en streaming (GPT-SoVITS Kurisu), secours edge-tts
  POST /api/stt      → transcription (faster-whisper)
  GET  /api/boot     → salutation de démarrage personnalisée
  GET  /api/health   → état des services
  GET/PUT /api/brain → cerveau choisi (principal ou rapide)
  /api/memory, /api/avatar, /api/sprites → mémoire, modèle 3D, portrait 2D
  POST /api/diag     → incidents de lecture audio (data/voice_diag.log)
"""
import asyncio
import json
import re
import logging
import threading
import time
import uuid
from collections import defaultdict
from contextlib import aclosing, asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path

from fastapi import (FastAPI, File, Form, HTTPException, Request, UploadFile, WebSocket,
                     WebSocketDisconnect)
from fastapi.responses import FileResponse, RedirectResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from . import emotion, live, memory, stt, tools, tts, voice
from .config import CONFIG
from .dialogue import LineParser
from . import llm
from .llm import complete, is_configured, stream_chat
from .persona import (BOOT_GREETING_PROMPT, FIRST_BOOT_GREETING, JA_TRANSLATE_PROMPT,
                      EMOTIONS, STYLE_BOOST, SUBTITLE_TRANSLATE_PROMPT, SYSTEM_PROMPT,
                      lab_reference, stable_system, with_turn_context)

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(levelname)s %(message)s")
log = logging.getLogger("amadeus")


# ------------------------------------------------------------------ démarrage

_warm = {"memory": False, "stt": False}
_loading_memory = threading.Event()


def _warmup_memory() -> None:
    try:
        memory.warmup()
        _warm["memory"] = True
    except Exception:
        log.exception("Préchargement mémoire impossible")
    finally:
        _loading_memory.clear()


def _warmup() -> None:
    """En vocal, Whisper peut écouter pendant le chargement des souvenirs."""
    if CONFIG.DISCORD:
        threading.Thread(target=_warmup_memory, name="memory-warmup", daemon=True).start()
    else:
        _warmup_memory()
    if CONFIG.STT_PRELOAD:
        try:
            stt.warmup()
            _warm["stt"] = True
        except Exception:
            log.exception("Préchargement Whisper impossible")
    emotion.warmup()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if not hasattr(_app.state, "launcher"):
        _loading_memory.set()
        threading.Thread(target=_warmup, name="warmup", daemon=True).start()
        threading.Thread(target=tts.warmup, name="tts-warmup", daemon=True).start()
    log.info("Amadeus en ligne → http://127.0.0.1:%d", CONFIG.PORT)
    yield


app = FastAPI(title="Amadeus", docs_url=None, redoc_url=None, lifespan=lifespan)
if CONFIG.DISCORD:
    from . import discord_api, discord_cfg, members
    app.include_router(discord_api.router)


@dataclass
class _Session:
    """Conversation en mémoire vive."""
    history: list[dict] = field(default_factory=list)
    profile: str | None = None   # profil figé (None = à relire)


_sessions: dict[str, _Session] = defaultdict(_Session)
_hist_lock = threading.Lock()
_memory_prefetch = live.MemoryPrefetch()


# ------------------------------------------------------------------ helpers

def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _parse_lines(raw: str) -> LineParser:
    """Analyse un texte complet au format de ligne (salutations)."""
    p = LineParser()
    p.feed(raw)
    p.finish()
    return p


async def _to_spoken_japanese(text: str) -> str:
    """Traduction de secours vers le japonais parlé, si le modèle a oublié la voix."""
    try:
        ja = await complete(
            [{"role": "user", "content": JA_TRANSLATE_PROMPT.format(text=text)}],
            max_tokens=300, temperature=0.4,
        )
        return tts.clean_text(ja) or text
    except Exception as e:
        log.warning("Traduction JP échouée (%s) — le texte original sera lu", e)
        return text


async def _subtitle(i: int, ja: str, user_message: str) -> tuple[int, str]:
    """Sous-titre d'une ligne japonaise que le modèle n'a pas traduite."""
    try:
        fr = await complete(
            [{"role": "user", "content": SUBTITLE_TRANSLATE_PROMPT.format(user=user_message[:300], ja=ja)}],
            max_tokens=200, temperature=0.3,
        )
        return i, fr.strip()
    except Exception as e:
        log.warning("Sous-titre de secours impossible (%s)", e)
        return i, ""


def _session_view(session_id: str) -> tuple[list[dict], str]:
    """Historique et profil tels qu'envoyés au LLM.

    Le profil est figé pour la session jusqu'au prochain élagage de l'historique : le
    réécrire entre-temps invaliderait le cache de l'API pour tout ce qui le suit."""
    with _hist_lock:
        s = _sessions[session_id]
        if s.profile is None:
            s.profile = memory.get_profile()
        return list(s.history), s.profile


def _remember_turn(session_id: str, user: str, assistant_raw: str) -> None:
    with _hist_lock:
        s = _sessions[session_id]
        s.history.append({"role": "user", "content": user})
        s.history.append({"role": "assistant", "content": assistant_raw})
        if len(s.history) > CONFIG.HISTORY_MAX_MESSAGES:
            del s.history[:-CONFIG.HISTORY_KEEP_MESSAGES]
            s.profile = None   # le cache repart de zéro ici : autant prendre le profil à jour


def _forget_turn(session_id: str, user: str) -> None:
    """La phrase était coupée en deux : son début et la réponse à ce début disparaissent."""
    with _hist_lock:
        h = _sessions[session_id].history
        if len(h) >= 2 and h[-2] == {"role": "user", "content": user}:
            del h[-2:]


def _retrieve_for(session_id: str, query: str, identity: str = "") -> list[dict]:
    # Le profil et l'historique restent disponibles pendant le chargement de
    # l'index. Attendre son verrou peut retarder la première réponse de 20 s.
    if CONFIG.DISCORD and _loading_memory.is_set():
        return []
    history, _ = _session_view(session_id)
    return memory.retrieve_relevant(
        query, identity=identity, exclude_users={m["content"] for m in history if m["role"] == "user"})


# ------------------------------------------------------------------ chat SSE

_FORWARD = {"say", "token", "line"}
_KANA_RE = re.compile(r"[぀-ヿ]")
_EN_WORDS = re.compile(r"\b(the|you|are|what|how|is|do|i'm|hello|hi|my|your|and|can|don't)\b", re.I)
_FR_HINT = re.compile(r"[éèêàùçôîâ]|\b(je|tu|le|la|les|est|pas|que|quoi|salut|ça|bonjour|mais|et|un|une|des)\b", re.I)


def _user_language(message: str) -> str:
    """Langue des sous-titres : celle du message (français par défaut, c'est l'interface)."""
    if _KANA_RE.search(message):
        return "Japanese"
    if _EN_WORDS.search(message) and not _FR_HINT.search(message):
        return "English"
    return "French"


@app.post("/api/chat")
async def chat(body: dict):
    message = (body.get("message") or "").strip()
    session_id = body.get("session_id") or str(uuid.uuid4())
    if not message:
        raise HTTPException(400, "message vide")
    if (body.get("mode") == "discord") != CONFIG.DISCORD:
        raise HTTPException(400, "mauvais mode de conversation")
    epoch = memory.generation()
    said = message
    identity, frame, line_limit = "", None, None
    spontaneous = CONFIG.DISCORD and bool(body.get("spontaneous"))
    check_address = CONFIG.DISCORD and body.get("check_address") is True and not spontaneous and not body.get("frame")
    if CONFIG.DISCORD:
        cfg = discord_cfg.load()
        if spontaneous and not cfg["spontaneous"]:
            raise HTTPException(409, "Interventions désactivées")
        frame = body.get("frame")
        if frame and (not cfg["vision_enabled"] or spontaneous or not isinstance(frame, str)
                      or len(frame) > 900000 or not re.fullmatch(r"data:image/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}", frame)):
            raise HTTPException(422, "Capture désactivée ou invalide")
        line_limit = discord_api.reply_plan(body, cfg)
        if not spontaneous and not frame and not body.get("missing_frame"):
            identity = members.key(cfg["guild_id"], body.get("speaker_id"))
            if identity:
                session_id += ":" + identity

        speaker = (body.get("speaker") or "").strip()[:60]
        if speaker:
            said = f"{speaker}: {message}"
    transient = CONFIG.DISCORD and (spontaneous or frame or body.get("missing_frame")
                                    or (body.get("speaker_id") and not identity))
    voice_hint = voice.clean_hint(body.get("voice"))
    filler = body.get("filler") if body.get("filler") in tts.REACTIONS else ""
    replaces = body.get("replaces") if isinstance(body.get("replaces"), str) else ""

    async def gen():
        t0 = time.perf_counter()
        ms = lambda: round((time.perf_counter() - t0) * 1000)
        timing: dict = {}
        usage: dict = {}
        try:
            if replaces:
                _forget_turn(session_id, replaces)
            history, profile = ([], "") if transient else await run_in_threadpool(_session_view, session_id)
            # La fiche suffit dans la conversation courante. Recherche vectorielle
            # uniquement pour rappeler un échange avec ce même compte.
            recall = identity and re.search(
                r"souvien|rappell|rappel[eo]|dernière fois|déjà parlé|hier|je t.ai dit|remember|last time",
                message, re.I)
            hits = [] if CONFIG.DISCORD and not recall else _memory_prefetch.take(session_id, message)
            timing["memory_prefetched"] = hits is not None and not CONFIG.DISCORD
            if hits is None:
                hits = await run_in_threadpool(_retrieve_for, session_id, message, identity)
            else:
                # cherché avant la fin de la phrase : l'historique a pu avancer depuis
                seen = {m["content"].strip()[:1000] for m in history if m["role"] == "user"}
                hits = [h for h in hits if h.get("user", "").strip() not in seen]
            timing["memory_ms"] = ms()
            # le cerveau principal tient le personnage seul ; GPT-OSS reçoit un renfort de style
            persona = SYSTEM_PROMPT + (STYLE_BOOST if llm.current_brain() in llm.STYLE_BOOSTED else "")
            length = "2-3 lines"
            prompt = message
            if CONFIG.DISCORD:
                persona = SYSTEM_PROMPT.partition("Example (the user wrote in French)")[0]
                if frame:
                    usage["model"] = CONFIG.VISION_MODEL
                turn = {**body, "context": [], "present": []} if frame else body
                persona, length, prompt = discord_api.voice_prompt(persona, said, turn, cfg)
                if identity:
                    prompt = (await run_in_threadpool(members.hint, identity)) + "\n" + prompt
            # du plus stable au plus variable : l'API réutilise le début commun des requêtes
            messages = [{"role": "system",
                         "content": stable_system(persona, memory.profile_block(profile))}]
            messages += history
            city = (tools.weather_city(message) if CONFIG.DISCORD and not (
                frame or spontaneous or check_address or body.get("missing_frame")) else None)
            if city is not None:
                forecast = await tools.run("get_weather", json.dumps({"city": city}))
                prompt += "\n\nWeather data from Open-Meteo for this question: " + forecast
                timing["weather_ms"] = ms()
            messages.append({"role": "user", "content": with_turn_context(
                prompt, memory.retrieved_block(hits), voice_hint, filler, tools.now_note(),
                reference=lab_reference(message))})
            if frame:
                messages[-1]["content"] = [{"type": "text", "text": messages[-1]["content"]},
                                           {"type": "image_url", "image_url": {"url": frame}}]
            if (not frame and (CONFIG.DISCORD or llm.current_brain() in llm.STYLE_BOOSTED)
                    and _user_language(message) != "Japanese"):
                # GPT-OSS oublie la langue des sous-titres au milieu d'un long contexte :
                # un rappel en toute fin, juste avant sa réponse
                lang = _user_language(message)
                messages.append({"role": "system", "content":
                    f"Reminder: reply as Kurisu, {length}, each `[emotion]<feminine casual Japanese> ||| "
                    f"<same sentence in {lang}>`. The subtitle after ||| MUST be in {lang}."})

            if check_address:
                messages.append({"role": "system", "content": discord_api.ADDRESS_CHECK})

            parser = LineParser(user_writes_japanese=bool(_KANA_RE.search(message)),
                                max_lines=line_limit, early_phrase=CONFIG.TTS_EARLY_PHRASE,
                                early_min_chars=CONFIG.TTS_EARLY_PHRASE_MIN_CHARS)
            meta_sent = False
            subtitles: list[asyncio.Task] = []   # lignes japonaises à sous-titrer

            def relay(events):
                nonlocal meta_sent
                for ev in events:
                    if ev["type"] == "translate":
                        subtitles.append(asyncio.create_task(_subtitle(ev["i"], ev["ja"], message)))
                    elif ev["type"] == "emotion" and not meta_sent:
                        meta_sent = True
                        yield _sse("meta", {"emotion": ev["emotion"], "session_id": session_id})
                    elif ev["type"] in _FORWARD:
                        if ev["type"] == "say":
                            timing.setdefault("first_say_ms", ms())
                        yield _sse(ev["type"], {k: v for k, v in ev.items() if k != "type"})

            def ready_subtitles(wait: bool):
                for t in [t for t in subtitles if wait or t.done()]:
                    subtitles.remove(t)
                    yield t

            small_talk = CONFIG.DISCORD and re.fullmatch(
                r"(?:(?:amadeus|kurisu|makise|salut|bonjour|merci|coucou|ça va|tu m.entends|t.es là)[\s,!?….-]*)+",
                message, re.I)
            source = (llm.stream_vision(messages) if frame else
                      stream_chat(messages, usage=usage, tools=city is None and not (small_talk or spontaneous)))
            async with aclosing(source):
                async for delta in source:
                    timing.setdefault("llm_first_token_ms", ms())
                    # [PASS] peut arriver en plusieurs fragments. Le parser attend la
                    # fermeture de la balise avant d'émettre la moindre voix.
                    if check_address and not parser.lines and re.match(
                            r"^\s*(?:\[\w+\]\s*)?\[PASS\]", parser.raw + delta, re.I):
                        yield _sse("skip", {})
                        return
                    for s in relay(parser.feed(delta)):
                        yield s
                    for t in ready_subtitles(False):
                        i, fr = t.result()
                        if fr and parser.set_fr(i, fr):
                            yield _sse("line", {"i": i, "fr": fr})
                    if line_limit and len(parser.lines) >= line_limit:
                        break
            for s in relay(parser.finish()):
                yield s
            for t in ready_subtitles(True):
                i, fr = await t
                if fr and parser.set_fr(i, fr):
                    yield _sse("line", {"i": i, "fr": fr})

            if parser.said_count == 0 and parser.reply:
                # le modèle a oublié la piste japonaise → traduction de secours
                ja = await _to_spoken_japanese(parser.reply)
                yield _sse("say", {"i": 0, "ja": ja, "emotion": parser.emotion})
                yield _sse("line", {"i": 0, "fr": parser.reply})
                parser.lines = [{"i": 0, "ja": ja, "fr": parser.reply, "emotion": parser.emotion}]

            emotion = parser.first_emotion or "neutral"
            reply = parser.reply or parser.say_ja
            if not transient and epoch == memory.generation():
                _remember_turn(session_id, said, parser.formatted() or parser.raw.strip())
            timing["llm_total_ms"] = ms()
            log.info("tour: %s", json.dumps({**timing, **usage}, ensure_ascii=False))
            yield _sse("done", {"reply": reply, "emotion": emotion, "timing": {**timing, **usage}})

            # Mémoire en arrière-plan (ne bloque pas la réponse)
            if not transient and (identity or not CONFIG.DISCORD):
                threading.Thread(target=memory.store_exchange, args=(said, reply, epoch, identity), daemon=True).start()
        except Exception as e:
            if frame:
                # Ne jamais écrire les données de la capture dans un journal d’erreur.
                log.warning("Vision indisponible (%s)", type(e).__name__)
                yield _sse("error", {"message": "Vision indisponible. Vérifie le modèle et la clé du fournisseur principal."})
            else:
                log.exception("Erreur /api/chat")
                yield _sse("error", {"message": str(e)})

    return StreamingResponse(
        gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ------------------------------------------------------------------ tts / stt

_gs_lock = asyncio.Lock()


def _abandon(waiter: asyncio.Future) -> None:
    """Renonce à une demande de verrou ; si elle vient d'aboutir, le verrou est rendu."""
    waiter.cancel()
    waiter.add_done_callback(
        lambda w: _gs_lock.release() if not w.cancelled() and w.exception() is None else None)


class _GsTurn:
    """Tour de parole auprès de GPT-SoVITS pour une requête (libération idempotente)."""

    def __init__(self) -> None:
        self.held = False

    async def acquire(self, request: Request) -> bool:
        """Attend son tour ; False si le navigateur a abandonné la phrase entre-temps.

        Une seule demande de verrou pendant toute l'attente : l'annuler et la refaire
        renverrait la phrase en fin de file, et la phrase 3 passerait avant la phrase 2."""
        waiter = asyncio.ensure_future(_gs_lock.acquire())
        try:
            while not waiter.done():
                await asyncio.wait({waiter}, timeout=0.25)
                if not waiter.done() and await request.is_disconnected():
                    _abandon(waiter)
                    return False
        except BaseException:
            _abandon(waiter)
            raise
        self.held = True
        if await request.is_disconnected():
            self.release()
            return False
        return True

    def release(self) -> None:
        if self.held:
            self.held = False
            _gs_lock.release()


class _ClosingStreamingResponse(StreamingResponse):
    """Quand le navigateur coupe la connexion, Starlette abandonne le générateur sans
    le fermer : le flux GPT-SoVITS restait ouvert sans lecteur, GPT-SoVITS se bloquait
    en écrivant dedans (verrou pris) et plus aucune phrase ne sortait pendant des
    minutes. Ici la fermeture est garantie."""

    def __init__(self, *args, on_close=None, **kwargs):
        super().__init__(*args, **kwargs)
        self._on_close = on_close

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            aclose = getattr(self.body_iterator, "aclose", None)
            if aclose is not None:
                try:
                    await aclose()
                except Exception:
                    pass
            if self._on_close is not None:
                self._on_close()


@app.post("/api/tts")
async def api_tts(body: dict, request: Request):
    """Voix de Kurisu. GPT-SoVITS → flux WAV (en-tête + PCM au fil de l'eau) ;
    sinon edge-tts → MP3 complet. Le type de contenu indique lequel."""
    text = tts.clean_text(body.get("text") or "")
    emotion = body.get("emotion") or "neutral"
    if not text:
        raise HTTPException(400, "texte vide")

    hit = tts.cached(text, emotion)
    if hit:
        audio, mime, engine = hit
        return Response(content=audio, media_type=mime, headers={"X-Amadeus-Engine": engine})

    # Une seule phrase à la fois chez GPT-SoVITS (il ne sait pas faire mieux) : les
    # suivantes attendent ici, où une phrase annulée (Kurisu interrompue) disparaît
    # sans avoir coûté une seconde de GPU.
    turn = _GsTurn()
    if not await turn.acquire(request):
        log.info("tts: phrase annulée avant GPT-SoVITS (%s…)", text[:12])
        return Response(status_code=204)
    try:
        stream = await run_in_threadpool(tts.open_stream, text, emotion)
    except BaseException:
        turn.release()
        raise
    if await request.is_disconnected():
        log.info("tts: phrase annulée pendant sa préparation (%s…)", text[:12])
        if stream is not None:
            stream.close()
        turn.release()
        return Response(status_code=204)
    if stream is not None:
        def close():
            # navigateur parti ou phrase finie → on coupe GPT-SoVITS et on passe la main
            stream.close()
            turn.release()

        async def relay():
            it = iter(stream)
            try:
                while True:
                    chunk = await run_in_threadpool(next, it, None)
                    if chunk is None:
                        break
                    yield chunk
            finally:
                close()

        return _ClosingStreamingResponse(relay(), on_close=close, media_type="audio/wav",
                                         headers={"X-Amadeus-Engine": "gpt-sovits", "Cache-Control": "no-store"})
    turn.release()
    try:
        audio, mime, engine = await run_in_threadpool(tts.synth_edge, text, emotion)
    except Exception as e:
        log.exception("Erreur TTS")
        raise HTTPException(502, f"TTS indisponible: {e}")
    return Response(content=audio, media_type=mime, headers={"X-Amadeus-Engine": engine})


@app.post("/api/stt")
async def api_stt(audio: UploadFile = File(...), trimmed: bool = Form(False), learn: bool = Form(True),
                  language: str = Form(""), names: str = Form(""), early: bool = Form(False)):
    """Phrase complète (maintenir pour parler, ou secours si le WebSocket est coupé)."""
    if CONFIG.DISCORD and early and (not stt.partials_enabled() or _gs_lock.locked()
                                     or discord_api.transcriber.slow):
        return {"deferred": True}
    data = await audio.read()
    if not data:
        raise HTTPException(400, "audio vide")
    try:
        pcm = await run_in_threadpool(stt.decode, data)
        if CONFIG.DISCORD:
            # Les voix du salon ne constituent pas une référence vocale individuelle.
            return await discord_api.transcriber.run(pcm, language or "auto", names[:300],
                                                     synthesizing=_gs_lock.locked())
        mood = (asyncio.ensure_future(run_in_threadpool(emotion.classify, pcm))
                if emotion.enabled() else None)
        # déjà découpé par le VAD du navigateur : inutile de le repasser dans celui de Whisper
        words, features = await asyncio.gather(
            run_in_threadpool(stt.transcribe_pcm, pcm, vad=not trimmed),
            run_in_threadpool(voice.safe_analyze, pcm),
        )
        hint = await run_in_threadpool(voice.summarize, features, words["text"],
                                       await emotion.settle(mood), learn)
        return {**words, "voice": hint}
    except HTTPException:
        raise
    except Exception:
        log.exception("Erreur STT")
        raise HTTPException(502, "STT indisponible")


@app.websocket("/api/listen")
async def api_listen(ws: WebSocket, session: str = ""):
    """Micro en direct : voir app/live.py."""
    if not CONFIG.local_origin(ws.headers.get("origin")):
        await ws.close(code=1008)
        return
    await ws.accept()
    sid = session[:64] or str(uuid.uuid4())
    listener = live.LiveListener(ws.send_json, sid, lambda q: _retrieve_for(sid, q), _memory_prefetch)
    try:
        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                break
            if msg.get("bytes") is not None:
                listener.on_audio(msg["bytes"])
            elif msg.get("text") is not None:
                await listener.on_text(msg["text"])
    except WebSocketDisconnect:
        pass
    finally:
        await listener.close()


@app.get("/api/reactions")
async def api_reactions():
    return {"reactions": tts.reactions_ready() if CONFIG.TTS_REACTIONS else []}


# ------------------------------------------------------------------ boot

def _boot_payload(p: LineParser, returning: bool) -> dict:
    return {
        "lines": [{"ja": l["ja"], "fr": l["fr"], "emotion": l["emotion"]} for l in p.lines if l["ja"]],
        "greeting": p.reply or p.say_ja,
        "emotion": p.first_emotion or "neutral",
        "returning": returning,
    }


@app.get("/api/boot")
async def api_boot(lang: str = "fr"):
    profile = await run_in_threadpool(memory.get_profile)
    if not profile or not is_configured():
        return _boot_payload(_parse_lines(FIRST_BOOT_GREETING), bool(profile))
    try:
        raw = await complete(
            [{"role": "user", "content": BOOT_GREETING_PROMPT.format(lang=lang, profile=profile)}],
            max_tokens=300,
        )
        p = _parse_lines(raw)
        if not p.said_count and p.reply:
            ja = await _to_spoken_japanese(p.reply)
            p.lines = [{"i": 0, "ja": ja, "fr": p.reply, "emotion": p.emotion}]
        return _boot_payload(p, True)
    except Exception as e:
        log.warning("Salutation LLM impossible (%s) — template", e)
        return _boot_payload(_parse_lines(
            "[neutral]…接続を確認。それで、続きを始める？ ||| …Connexion rétablie. Alors, on reprend ?"), True)


# ------------------------------------------------------------------ cerveau

@app.get("/api/brain")
async def api_brain():
    return llm.brains_info()


@app.put("/api/brain")
async def api_brain_set(body: dict):
    try:
        await run_in_threadpool(llm.set_brain, str(body.get("brain", "")))
    except ValueError as e:
        raise HTTPException(400, str(e))
    return llm.brains_info()


# ------------------------------------------------------------------ admin

_DIAG_FILE = CONFIG.DATA_DIR / "voice_diag.log"
_diag_lock = threading.Lock()


@app.post("/api/diag")
async def api_diag(body: dict):
    """Incidents de lecture remontés par le navigateur (trous de son, interruptions)."""
    line = json.dumps(body, ensure_ascii=False)[:1000]
    log.info("voix: %s", line)
    with _diag_lock:
        if _DIAG_FILE.exists() and _DIAG_FILE.stat().st_size > 512_000:
            _DIAG_FILE.replace(_DIAG_FILE.with_suffix(".old.log"))
        with _DIAG_FILE.open("a", encoding="utf-8") as f:
            f.write(line + "\n")
    return Response(status_code=204)


@app.get("/api/health")
async def api_health():
    gs_ok, mem = await asyncio.gather(
        run_in_threadpool(tts.gptsovits_reachable),
        run_in_threadpool(memory.stats),
    )
    return {
        "mode": CONFIG.MODE,
        "llm": {"configured": is_configured(), "model": llm.current_model(), "brain": llm.current_brain()},
        "tts": {"gpt_sovits": gs_ok, "ref_audio_ok": Path(CONFIG.TTS_REF_AUDIO).exists()},
        "stt": {**stt.model_status(), "ready": _warm["stt"]},
        "memory": {"exchanges": mem["exchanges"], "ready": _warm["memory"]},
    }


@app.get("/api/memory")
async def api_memory():
    return await run_in_threadpool(memory.stats)


@app.put("/api/memory")
async def api_memory_put(body: dict):
    """Édition manuelle du profil mémoire."""
    profile = (body.get("profile") or "").strip()
    if not profile:
        raise HTTPException(400, "profil vide — utilise DELETE pour tout effacer")
    await run_in_threadpool(memory.save_profile, profile)
    with _hist_lock:
        for s in _sessions.values():
            s.profile = None   # modification manuelle : prise en compte tout de suite
    return {"ok": True, "size": len(profile)}


@app.delete("/api/memory")
async def api_memory_delete(keep_persona: bool = False):
    await run_in_threadpool(memory.wipe, keep_persona)
    _memory_prefetch.clear()
    with _hist_lock:
        _sessions.clear()
    if CONFIG.DISCORD:
        await discord_api.clear_context()
    else:
        await run_in_threadpool(voice.baseline().clear)
    return {"ok": True}


# ------------------------------------------------------------------ avatar

_MODELS_DIR = CONFIG.FRONTEND_DIR / "vendor" / "models"


def _avatar_path() -> Path:
    return _MODELS_DIR / "current.vrm"


@app.get("/api/avatar")
async def api_avatar_get():
    p = _avatar_path()
    if not p.exists():
        raise HTTPException(404, "aucun avatar configuré")
    return FileResponse(p, media_type="model/gltf-binary", filename="current.vrm")


@app.post("/api/avatar")
async def api_avatar_post(file: UploadFile = File(...)):
    if not (file.filename or "").lower().endswith(".vrm"):
        raise HTTPException(400, "il faut un fichier .vrm")
    data = await file.read()
    if len(data) < 10_000:
        raise HTTPException(400, "fichier .vrm trop petit / invalide")
    await run_in_threadpool(_avatar_path().write_bytes, data)
    return {"ok": True, "size": len(data)}


@app.delete("/api/avatar")
async def api_avatar_delete():
    """Supprime l'avatar personnalisé → retour au Kurisu par défaut."""
    _avatar_path().unlink(missing_ok=True)
    return {"ok": True, "kurisu_available": (_MODELS_DIR / "kurisu.vrm").exists()}


# ------------------------------------------------------------------ portrait 2D
# Images fournies par l'utilisateur, une par émotion (+ variante bouche ouverte).
# Nom du fichier = émotion : neutral/neutre, joy/joie, angry/colere, sad/triste,
# shy/gene, surprised/surprise ; suffixe _talk ou _parle pour la bouche ouverte.

_SPRITES_DIR = CONFIG.FRONTEND_DIR / "vendor" / "sprites"
_SPRITE_EXTS = (".png", ".webp", ".jpg", ".jpeg", ".gif")
_SPRITE_ALIASES = {
    "neutral": "neutral", "neutre": "neutral", "normal": "neutral", "default": "neutral",
    "joy": "joy", "joie": "joy", "happy": "joy", "content": "joy",
    "angry": "angry", "colere": "angry", "fache": "angry", "fachee": "angry",
    "sad": "sad", "triste": "sad",
    "shy": "shy", "gene": "shy", "genee": "shy", "embarrassed": "shy",
    "surprised": "surprised", "surprise": "surprised",
}


def _sprite_key(filename: str) -> str | None:
    """'Joie_parle.PNG' → 'joy_talk' ; None si le nom ne correspond à aucune émotion."""
    import unicodedata
    stem = Path(filename).stem.lower().strip()
    stem = "".join(c for c in unicodedata.normalize("NFD", stem) if unicodedata.category(c) != "Mn")
    stem = re.sub(r"[\s\-]+", "_", stem)
    talk = False
    for suf in ("_talk", "_parle", "_open", "_bouche"):
        if stem.endswith(suf):
            stem, talk = stem[: -len(suf)], True
            break
    emo = _SPRITE_ALIASES.get(stem)
    return f"{emo}_talk" if emo and talk else emo


def _sprite_files() -> dict[str, Path]:
    out: dict[str, Path] = {}
    if _SPRITES_DIR.exists():
        for f in _SPRITES_DIR.iterdir():
            if f.suffix.lower() in _SPRITE_EXTS:
                out[f.stem] = f
    return out


@app.get("/api/sprites")
async def api_sprites():
    files = _sprite_files()

    def url(f: Path | None) -> str | None:
        return f"/vendor/sprites/{f.name}?v={int(f.stat().st_mtime)}" if f else None

    res = {}
    for emo in EMOTIONS:
        idle, talk = files.get(emo), files.get(f"{emo}_talk")
        if idle or talk:
            res[emo] = {"idle": url(idle or talk), "talk": url(talk)}
    return {"sprites": res}


@app.post("/api/sprites")
async def api_sprites_post(files: list[UploadFile] = File(...)):
    _SPRITES_DIR.mkdir(parents=True, exist_ok=True)
    saved, ignored = [], []
    for f in files:
        ext = Path(f.filename or "").suffix.lower()
        key = _sprite_key(f.filename or "")
        if ext not in _SPRITE_EXTS or not key:
            ignored.append(f.filename)
            continue
        data = await f.read()
        if len(data) > 25_000_000:
            ignored.append(f.filename)
            continue
        for old in _SPRITES_DIR.glob(f"{key}.*"):
            old.unlink(missing_ok=True)
        await run_in_threadpool((_SPRITES_DIR / f"{key}{'.jpg' if ext == '.jpeg' else ext}").write_bytes, data)
        saved.append(key)
    return {"saved": saved, "ignored": ignored}


@app.delete("/api/sprites")
async def api_sprites_delete():
    for f in _sprite_files().values():
        f.unlink(missing_ok=True)
    return {"ok": True}


# ------------------------------------------------------------------ frontend

@app.get("/")
async def index():
    if CONFIG.DISCORD:
        return RedirectResponse("/admin")
    return FileResponse(CONFIG.FRONTEND_DIR / "index.html", headers={"Cache-Control": "no-cache"})


class _RevalidateCode:
    """JS/CSS : toujours revalidés (304 si inchangés) → jamais de vieille version en cache.

    Middleware ASGI pur, volontairement : un @app.middleware("http") cache aux routes
    la déconnexion du navigateur. Les phrases annulées (Kurisu interrompue) partaient
    alors quand même à GPT-SoVITS, et les flux abandonnés restaient ouverts."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith(("/js/", "/css/")):
            return await self.app(scope, receive, send)

        async def send_no_cache(message):
            if message["type"] == "http.response.start":
                headers = [(k, v) for k, v in message.get("headers", []) if k.lower() != b"cache-control"]
                message = {**message, "headers": headers + [(b"cache-control", b"no-cache")]}
            await send(message)

        await self.app(scope, receive, send_no_cache)


app.add_middleware(_RevalidateCode)


app.mount("/css", StaticFiles(directory=str(CONFIG.FRONTEND_DIR / "css")), name="css")
app.mount("/js", StaticFiles(directory=str(CONFIG.FRONTEND_DIR / "js")), name="js")
app.mount("/vendor", StaticFiles(directory=str(CONFIG.FRONTEND_DIR / "vendor")), name="vendor")


def main():
    import uvicorn

    uvicorn.run("app.main:app", host="127.0.0.1", port=CONFIG.PORT, log_level="info")


if __name__ == "__main__":
    main()
