"""Reconnaissance vocale via faster-whisper (GPU si possible, sinon CPU)."""
import io
import logging
import os
import re
import sys
import threading
from pathlib import Path

import numpy as np

from .config import CONFIG, ROOT_DIR
from . import whisper_choices

log = logging.getLogger("amadeus.stt")

_model = None
_model_name = whisper_choices.selected()
_precision = "float16"
_switch_lock = threading.Lock()
_switching = None
# Indice de vocabulaire : sans lui, Whisper entend « Curissu » au lieu de « Kurisu »
_VOCAB = "Makise, Kurisu, Amadeus, Christina, Okabe, Mayuri, Daru, Suzuha, Steins;Gate."
_FILLER_PROMPTS = {
    "fr": " Euh… bah, je sais pas… hmm, attends, ah ouais ?",
    "en": " Um… well, I don't know… hmm, wait, oh yeah?",
}
_model_device = None
_last_language: str | None = None
_load_lock = threading.RLock()
# Une inférence à la fois : une passe provisoire ne doit pas ralentir la passe finale
_infer_lock = threading.Lock()
_backup_lock = threading.Lock()
_backup = None
fast_backup_ready = False


def _add_cuda_dll_dirs() -> None:
    """Rend les DLL cuBLAS/cuDNN utilisables par ctranslate2 (GPU).

    CTranslate2 ne trouve pas les DLL via add_dll_directory seul : il faut les
    PRÉ-CHARGER avec ctypes. Sources : wheels nvidia-* du venv backend, sinon
    torch/lib du venv GPT-SoVITS (torch CUDA déjà installé là-bas).
    """
    import ctypes

    candidates = list(Path(sys.prefix).glob("Lib/site-packages/nvidia/*/bin"))
    torch_lib = (ROOT_DIR / "tts-server" / "GPT-SoVITS" / "venv"
                 / "Lib" / "site-packages" / "torch" / "lib")
    if torch_lib.exists():
        candidates.append(torch_lib)
    for base in candidates:
        os.add_dll_directory(str(base))
    for base in candidates:
        for dll in ["cudart64_12.dll", "cublas64_12.dll", "cublasLt64_12.dll",
                    "cudnn64_9.dll"]:
            p = base / dll
            if p.exists():
                try:
                    ctypes.WinDLL(str(p))
                except OSError:
                    pass


def _load(device: str, compute_type: str = "float16", source=None):
    from faster_whisper import WhisperModel

    if device == "cuda":
        return WhisperModel(source or _model_name, device="cuda", compute_type=compute_type)
    return WhisperModel(source or _model_name, device="cpu", compute_type="int8")


def get_model():
    global _model, _model_device, _precision
    with _load_lock:
        if _model is not None:
            return _model
        if CONFIG.STT_DEVICE in ("auto", "cuda"):
            try:
                _add_cuda_dll_dirs()
                precision = "float16"
                if CONFIG.DISCORD:
                    # La scène, le stream et GPT-SoVITS occupent aussi la mémoire vidéo.
                    import ctranslate2
                    if "int8_float16" in ctranslate2.get_supported_compute_types("cuda"):
                        precision = "int8_float16"
                _model, _model_device = _load("cuda", precision), "cuda"
                _precision = precision
                log.info("Whisper %s chargé sur GPU (cuda/%s)", _model_name, precision)
                return _model
            except Exception as e:
                log.warning("Whisper GPU impossible (%s) → fallback CPU int8", e)
        _model, _model_device = _load("cpu"), "cpu"
        log.info("Whisper %s chargé sur CPU (int8)", _model_name)
        return _model


def model_status():
    return {"model": _model_name, "device": _model_device, "switching": _switching}


def unload():
    """Libère les modèles à l'arrêt du client sans fermer le tableau de bord."""
    global _model, _model_device, _backup, fast_backup_ready
    with _switch_lock, _load_lock, _backup_lock:
        if _model is not None:
            _model.model.unload_model()
        _model = _model_device = _backup = None
        fast_backup_ready = False


def switch_model(name):
    """Télécharger avant la bascule. Ne jamais garder deux modèles en VRAM."""
    global _model, _model_name, _switching
    if not CONFIG.DISCORD or name not in whisper_choices.MODELS:
        raise ValueError("Modèle de transcription inconnu")
    if not _switch_lock.acquire(blocking=False):
        raise BlockingIOError("Un changement est déjà en cours.")
    try:
        _switching = name
        if name == _model_name and _model is not None:
            return
        source = whisper_choices.prepare(name)
        if not _load_lock.acquire(timeout=6):
            raise BlockingIOError("Transcription occupée. Réessaie après la phrase.")
        try:
            old = get_model()
            replacement = None
            old.model.unload_model()
            try:
                replacement = _load(_model_device, _precision, source)
                whisper_choices.remember(name)
            except Exception:
                # Décharger le remplaçant avant de restaurer les poids précédents.
                if replacement is not None:
                    replacement.model.unload_model()
                old.model.load_model()
                raise
            _model, _model_name = replacement, name
            log.info("Whisper actif : %s (%s)", name, _model_device)
        finally:
            _load_lock.release()
    finally:
        _switching = None
        _switch_lock.release()


def _cpu_fallback():
    """Recharge en CPU après une erreur GPU au moment de la transcription."""
    global _model, _model_device
    with _load_lock:
        if _model_device != "cpu":
            log.warning("Erreur GPU en transcription → bascule Whisper sur CPU")
            _model, _model_device = _load("cpu"), "cpu"
        return _model


def _prompt(language: str | None, names: str) -> str:
    """Whisper imite le style de son amorce : avec des hésitations, il garde les « euh »."""
    if CONFIG.DISCORD:
        # Une phrase d'exemple peut être recopiée sur un bruit ou un silence.
        # Le client fournit déjà les noms d'appel et les pseudos du salon.
        return names.strip() or "Amadeus, Kurisu, Makise"
    return _VOCAB + _FILLER_PROMPTS.get(language or "", "")


_FALSE_CALL = re.compile(r"(?:(?:on\s+)?parle\s+[aà]\s+amad[eé]us[\s,.:;!?…-]*)+", re.I)


def _discord_text(text, prompt):
    if _FALSE_CALL.fullmatch(text):
        return ""
    # Écarter une énumération recopiée depuis le vocabulaire du salon.
    words = text.strip(" ,.!?…").casefold()
    if words.count(",") >= 2 and words in prompt.casefold():
        return ""
    return text


def _transcribe(model, audio, *, vad: bool, partial: bool, language: str | None,
                names: str, lock=_infer_lock) -> dict:
    global _last_language
    language = language or CONFIG.STT_LANGUAGE
    forced = None if language in ("", "auto") else language
    known = forced or _last_language
    # provisoire : la langue de la dernière phrase évite une détection à chaque passage
    lang = forced or (known if partial else None)
    options = {"temperature": 0.0, "without_timestamps": True} if partial else {}
    if CONFIG.DISCORD:
        # Éviter de décoder les tampons vides ou quasi silencieux de WebRTC.
        if audio is not None and (not len(audio) or np.max(np.abs(audio)) < 0.002):
            return {"text": "", "language": lang or "auto"}
        # Un seul passage, même sur un fond de musique, pour ne pas bloquer le salon.
        options.update(temperature=0.0, without_timestamps=True, max_new_tokens=160)
    prompt = _prompt(known, names)
    with lock:
        segments, info = model.transcribe(
            audio,
            language=lang,
            vad_filter=vad,
            beam_size=1,
            condition_on_previous_text=False,
            initial_prompt=prompt,
            **options,
        )
        # `segments` est un générateur : l'inférence se fait ici, sous le verrou
        text = _unloop("".join(seg.text for seg in segments).strip())
    if CONFIG.DISCORD:
        text = _discord_text(text, prompt)
    elif text and not partial:
        _last_language = info.language
    return {"text": text, "language": info.language}


# Whisper part parfois en boucle sur du bruit (« c'est bon, c'est bon, c'est bon… ») : un
# même bout de phrase répété au moins 3 fois d'affilée est ramené à une seule fois
_LOOP_RE = re.compile(r"(\S.{3,80}?)(?:[\s,.!?…-]*\1){2,}", re.S | re.I)
_SEP = " ,.!?…-"


def _unloop(text: str) -> str:
    for _ in range(5):
        m = _LOOP_RE.search(text)
        if not m:
            break
        unit, rest = m.group(1), text[m.end():]
        tail = rest.strip(_SEP)
        if tail and unit.lower().startswith(tail.lower()):   # dernière répétition coupée
            rest = ""
        text = (text[:m.start()] + unit.rstrip(_SEP) + rest).strip()
    return text


def on_gpu() -> bool:
    return _model_device == "cuda"


def _load_backup(names):
    from faster_whisper import WhisperModel

    global _backup
    with _backup_lock:
        if _backup is not None:
            return _backup
        for name in dict.fromkeys(names):
            try:
                _backup = WhisperModel(name, device="cpu", compute_type="int8",
                                       cpu_threads=4, local_files_only=True)
            except (OSError, ValueError):
                continue
            log.info("Secours Discord : Whisper %s sur CPU", name)
            return _backup
    return None


def transcribe_backup(audio: np.ndarray, *, language: str, names: str) -> dict:
    """Secours Discord indépendant du verrou CUDA. Aucun téléchargement dans le vocal."""
    model = _load_backup(("base", "small", _model_name))
    if model is None:
        raise RuntimeError("Aucun modèle Whisper local disponible en secours")
    return _transcribe(model, audio, vad=True, partial=False, language=language, names=names,
                       lock=_backup_lock)


def warmup() -> None:
    global fast_backup_ready
    get_model()
    if CONFIG.DISCORD and on_gpu():
        # Pendant la synthèse, seul le petit modèle local tient le rythme du salon.
        try:
            fast_backup_ready = _load_backup(("base",)) is not None
        except Exception as e:
            log.warning("Préchargement du secours vocal impossible (%s)", e)


def partials_enabled() -> bool:
    """Transcription en direct : sur GPU en auto ; sur CPU elle prendrait du retard."""
    if CONFIG.STT_PARTIALS == "on":
        return True
    return CONFIG.STT_PARTIALS == "auto" and _model_device == "cuda"


def decode(audio_bytes: bytes) -> np.ndarray:
    """wav/webm/mp3 → float32 mono 16 kHz (PyAV, en mémoire)."""
    from faster_whisper.audio import decode_audio

    return decode_audio(io.BytesIO(audio_bytes), sampling_rate=16000)


def transcribe_pcm(audio: np.ndarray, *, partial: bool = False, vad: bool = False,
                   language: str | None = None, names: str = "") -> dict:
    """→ {text, language}. `vad=False` : l'audio a déjà été découpé par le navigateur."""
    args = dict(vad=vad, partial=partial, language=language, names=names)
    # Le sélecteur ne doit pas décharger le modèle au milieu d'une phrase.
    with _load_lock:
        model = get_model()
        try:
            return _transcribe(model, audio, **args)
        except RuntimeError:
            return _transcribe(_cpu_fallback(), audio, **args)


def transcribe(audio_bytes: bytes, *, vad: bool = True) -> dict:
    """→ {text, language}. Accepte wav/webm/mp3 (décodage via PyAV)."""
    return transcribe_pcm(decode(audio_bytes), vad=vad)
