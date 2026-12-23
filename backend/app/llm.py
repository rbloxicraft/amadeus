"""Client LLM — deux « cerveaux » compatibles OpenAI, au choix dans l'interface.

  main   : cerveau principal (LLM_API_KEY / LLM_BASE_URL / LLM_MODEL dans .env)
  gptoss : GPT-OSS 120B chez Groq (GROQ_API_KEY), gratuit et rapide, mais quota par minute
  deepseek : DeepSeek (DEEPSEEK_API_KEY), rapide et régulier, payant (très peu cher)

Le choix est enregistré dans data/settings.json et s'applique dès le message suivant.
Les clients sont créés une seule fois par cerveau et réutilisés : la connexion HTTPS
reste ouverte entre deux messages. Le client async sert la boucle d'uvicorn ; le
client sync sert les threads d'arrière-plan (résumé mémoire).
"""
import json
import logging
import re
import threading
import time

import httpx
import openai
from openai import AsyncOpenAI, OpenAI

from .config import CONFIG
from .persona import EMOTIONS

log = logging.getLogger("amadeus.llm")

BRAINS = {
    "main": {
        "label": "Principal",
        "detail": CONFIG.MODEL,
        "key": CONFIG.API_KEY, "base_url": CONFIG.BASE_URL, "model": CONFIG.MODEL,
        # la « réflexion » de certains modèles ajoute plusieurs secondes : coupée
        # (paramètre retiré automatiquement si l'API ne le connaît pas)
        "extra": {"extra_body": {"thinking": {"type": "disabled"}}} if CONFIG.DISABLE_THINKING else {},
    },
    "gptoss": {
        "label": "Rapide",
        "detail": "GPT-OSS 120B via Groq (gratuit)",
        "key": CONFIG.GROQ_API_KEY, "base_url": CONFIG.GROQ_BASE_URL, "model": CONFIG.GROQ_MODEL,
        # modèle à raisonnement : effort minimal, sinon il réfléchit avant de parler
        "extra": {"reasoning_effort": "low"},
    },
    "deepseek": {
        "label": "DeepSeek",
        "detail": f"{CONFIG.DEEPSEEK_MODEL} (rapide, régulier)",
        "key": CONFIG.DEEPSEEK_API_KEY, "base_url": CONFIG.DEEPSEEK_BASE_URL, "model": CONFIG.DEEPSEEK_MODEL,
        "extra": {"extra_body": {"thinking": {"type": "disabled"}}}
        if CONFIG.DISCORD and CONFIG.DISABLE_THINKING else {},
    },
}
# cerveaux qui ont besoin du renfort de style (persona.STYLE_BOOST) et du rappel de format
STYLE_BOOSTED = {"gptoss", "deepseek"}
_KEY_NAMES = {"main": "LLM_API_KEY", "gptoss": "GROQ_API_KEY", "deepseek": "DEEPSEEK_API_KEY"}
_ALIASES = {"glm": "main"}   # ancien nom du cerveau principal
DEFAULT_BRAIN = _ALIASES.get(CONFIG.BRAIN, CONFIG.BRAIN)
if DEFAULT_BRAIN not in BRAINS:
    DEFAULT_BRAIN = "main"

_SETTINGS = CONFIG.DATA_DIR / "settings.json"
_lock = threading.Lock()
_async_clients: dict[str, AsyncOpenAI] = {}
_sync_clients: dict[str, OpenAI] = {}
_extra_ok: dict[str, bool] = {k: True for k in BRAINS}   # False si l'API refuse le paramètre
_usage_ok: dict[str, bool] = {k: True for k in BRAINS}   # False si l'API refuse stream_options

_EMOTION_RE = re.compile(r"^\s*\[(" + "|".join(EMOTIONS) + r")\]\s*")


# ---------------------------------------------------------------- choix du cerveau

def _configured(brain: str) -> bool:
    key = BRAINS[brain]["key"]
    return bool(key) and "colle-ta-cle" not in key.lower()


def _load_brain() -> str:
    try:
        b = json.loads(_SETTINGS.read_text(encoding="utf-8")).get("brain")
        b = _ALIASES.get(b, b)
        if b in BRAINS:
            return b
    except (OSError, ValueError):
        pass
    return DEFAULT_BRAIN


_brain = _load_brain()


def current_brain() -> str:
    return _brain


def set_brain(brain: str) -> None:
    global _brain
    brain = _ALIASES.get(brain, brain)
    if brain not in BRAINS:
        raise ValueError(f"cerveau inconnu : {brain}")
    if not _configured(brain):
        raise ValueError(f"clé API manquante pour {BRAINS[brain]['label']}")
    with _lock:
        try:
            data = json.loads(_SETTINGS.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = {}
        data["brain"] = brain
        _SETTINGS.write_text(json.dumps(data, indent=2), encoding="utf-8")
        _brain = brain
        _cooldown_until.pop(brain, None)  # réessai volontaire après un rechargement
    log.info("Cerveau : %s (%s)", BRAINS[brain]["label"], BRAINS[brain]["model"])


def brains_info() -> dict:
    return {
        "current": _brain,
        "options": [{"id": k, "label": b["label"], "detail": b["detail"], "model": b["model"],
                     "configured": _configured(k)} for k, b in BRAINS.items()],
    }


def is_configured() -> bool:
    return _configured(_brain)


def current_model() -> str:
    return BRAINS[_brain]["model"]


# ---------------------------------------------------------------- clients

def _require_key(brain: str) -> None:
    if not _configured(brain):
        raise RuntimeError(f"{_KEY_NAMES[brain]} manquant dans backend/.env")


def get_client(brain: str | None = None) -> AsyncOpenAI:
    brain = brain or _brain
    _require_key(brain)
    if brain not in _async_clients:
        b = BRAINS[brain]
        # Groq : aucun nouvel essai en cas de quota dépassé (429) → bascule immédiate sur
        # cerveau principal au lieu d'attendre la fin de la minute
        # La lecture vocale et la question suivante dépassent souvent les 5 s
        # d'inactivité du pool par défaut. Réutiliser la connexion si le serveur le permet.
        http = None
        if CONFIG.DISCORD:
            http = httpx.AsyncClient(timeout=60.0, follow_redirects=True,
                                     limits=httpx.Limits(keepalive_expiry=45.0))
        _async_clients[brain] = AsyncOpenAI(api_key=b["key"], base_url=b["base_url"], timeout=60.0,
                                            http_client=http, max_retries=0 if brain == "gptoss" else 1)
    return _async_clients[brain]


def get_sync_client(brain: str | None = None) -> OpenAI:
    brain = brain or _brain
    _require_key(brain)
    if brain not in _sync_clients:
        b = BRAINS[brain]
        _sync_clients[brain] = OpenAI(api_key=b["key"], base_url=b["base_url"],
                                      timeout=90.0, max_retries=1)
    return _sync_clients[brain]


def _extra(brain: str) -> dict:
    return BRAINS[brain]["extra"] if _extra_ok[brain] else {}


def _drop_extra(brain: str, err: Exception) -> bool:
    """Si l'API rejette le paramètre spécial (thinking / reasoning), on le retire pour
    toute la suite. → True si un nouvel essai est utile."""
    msg = str(err).lower()
    if _extra_ok[brain] and BRAINS[brain]["extra"] and ("thinking" in msg or "reasoning" in msg):
        log.warning("%s refuse le paramètre spécial → retiré (%s)", BRAINS[brain]["label"], err)
        _extra_ok[brain] = False
        return True
    return False


# ---------------------------------------------------------------- appels

# L'offre gratuite de Groq est limitée en jetons par minute (8 000 pour GPT-OSS 120B,
# soit 2-3 messages avec la mémoire). Quand elle est épuisée, le message part sur le
# cerveau principal
# et Groq est laissé au repos jusqu'à la fin de la fenêtre indiquée par l'API.
_cooldown_until: dict[str, float] = {}
_fast_retry_at = 0.0


def _route() -> list[str]:
    """Cerveaux à essayer, dans l'ordre : le choisi, puis les secours (DeepSeek, le plus
    rapide, avant le principal). Un cerveau au quota épuisé est sauté un moment."""
    order = [b for b in (_brain, "deepseek", "main") if _configured(b)]
    order = list(dict.fromkeys(order)) or [_brain]
    ready = [b for b in order if time.monotonic() >= _cooldown_until.get(b, 0)]
    return ready or order[-1:]


def _rate_limited(brain: str, err: openai.RateLimitError) -> None:
    wait = 20.0
    try:
        h = err.response.headers
        wait = float(h.get("retry-after") or h.get("x-ratelimit-reset-tokens", "20").rstrip("s") or 20)
    except Exception:
        pass
    wait = min(max(wait, 5.0), 120.0)
    _cooldown_until[brain] = time.monotonic() + wait
    log.warning("%s : quota par minute atteint → cerveau de secours pendant %.0f s", BRAINS[brain]["label"], wait)


def _drop_usage(brain: str, err: Exception, kwargs: dict) -> bool:
    """Certaines API refusent `stream_options` : on s'en passe, la réponse compte plus."""
    msg = str(err).lower()
    if "stream_options" in kwargs and ("stream_options" in msg or "include_usage" in msg):
        log.warning("%s refuse stream_options → compteurs de cache indisponibles", BRAINS[brain]["label"])
        _usage_ok[brain] = False
        del kwargs["stream_options"]
        return True
    return False


async def _create(brain: str, *, want_usage: bool = False, **kwargs):
    client = get_client(brain)
    kwargs.setdefault("model", BRAINS[brain]["model"])
    if want_usage and _usage_ok[brain]:
        kwargs["stream_options"] = {"include_usage": True}
    while True:
        try:
            return await client.chat.completions.create(**kwargs, **_extra(brain))
        except openai.BadRequestError as e:
            if not (_drop_usage(brain, e, kwargs) or _drop_extra(brain, e)):
                raise


async def _create_routed(*, report=None, **kwargs):
    global _fast_retry_at
    route = _route()
    for i, brain in enumerate(route):
        try:
            model = BRAINS[brain]["model"]
            fast = CONFIG.DISCORD_FALLBACK_MODEL
            if (CONFIG.DISCORD and brain == "main" and _brain != "main" and fast
                    and fast != model and time.monotonic() >= _fast_retry_at):
                try:
                    result = await _create(brain, model=fast, **kwargs)
                    model = fast
                except openai.APIStatusError as exc:
                    if exc.status_code not in (400, 403, 404, 429, 503):
                        raise
                    _fast_retry_at = time.monotonic() + 300
                    log.warning("Relais %s indisponible (%s), retour à %s", fast, exc.status_code, model)
                    result = await _create(brain, **kwargs)
            else:
                result = await _create(brain, **kwargs)
            if report is not None:
                report["model"] = model
            return result
        except openai.APIStatusError as e:
            balance_exhausted = CONFIG.DISCORD and e.status_code == 402
            if i == len(route) - 1 or (e.status_code != 429 and not balance_exhausted):
                raise
            if e.status_code == 429:
                _rate_limited(brain, e)
            else:
                # Un solde épuisé n'est pas un quota par minute. La même route
                # sert au dialogue et au juge de modération.
                _cooldown_until[brain] = time.monotonic() + 1800
                log.warning("%s : solde insuffisant (402), relais par %s pendant 30 min",
                            BRAINS[brain]["label"], BRAINS[route[i + 1]]["label"])


def read_usage(usage) -> dict:
    """Compteurs de jetons, quel que soit le fournisseur.

    OpenAI, Groq, Z.ai : usage.prompt_tokens_details.cached_tokens ;
    DeepSeek : usage.prompt_cache_hit_tokens."""
    details = getattr(usage, "prompt_tokens_details", None)
    cached = getattr(details, "cached_tokens", None) if details is not None else None
    if cached is None:
        cached = getattr(usage, "prompt_cache_hit_tokens", None)
    prompt = getattr(usage, "prompt_tokens", None)
    return {
        "prompt_tokens": prompt,
        "cached_tokens": cached,
        "completion_tokens": getattr(usage, "completion_tokens", None),
        "cache_hit_pct": round(100 * cached / prompt) if prompt and cached is not None else None,
    }


async def stream_vision(messages):
    """Une seule image sur le fournisseur principal. Aucun repli vers une autre API."""
    stream = await get_client("main").chat.completions.create(
        model=CONFIG.VISION_MODEL, messages=messages, stream=True, max_tokens=1200)
    async with stream:
        async for chunk in stream:
            if chunk.choices and chunk.choices[0].delta.content:
                yield chunk.choices[0].delta.content


async def stream_chat(messages: list[dict], max_tokens: int = 600, usage: dict | None = None,
                      tools: bool = False):
    """Stream les deltas de texte du cerveau choisi. Lève une exception en cas d'erreur.

    `usage` : dictionnaire rempli à la fin du flux avec les compteurs de jetons et de cache.
    `tools` : le cerveau peut appeler les outils (météo, recherche web). Le texte arrive
    toujours au fil de l'eau ; s'il demande un outil, on l'exécute et on relance (2 fois max)."""
    from . import tools as tl
    messages = list(messages)
    for round_ in range(3):
        kw = {"tools": tl.specs()} if tools and round_ < 2 else {}
        stream = await _create_routed(report=usage, messages=messages, stream=True, temperature=0.8,
                                      max_tokens=max_tokens, want_usage=usage is not None, **kw)
        text, calls = "", {}
        async with stream:
            async for chunk in stream:
                if usage is not None and getattr(chunk, "usage", None):
                    usage.update(read_usage(chunk.usage))
                if not chunk.choices:
                    continue
                delta = chunk.choices[0].delta
                if delta and delta.content:
                    text += delta.content
                    yield delta.content
                for tc in (delta.tool_calls or []) if delta else []:
                    c = calls.setdefault(tc.index or 0, {"id": "", "name": "", "args": ""})
                    c["id"] = tc.id or c["id"]
                    if tc.function:
                        c["name"] += tc.function.name or ""
                        c["args"] += tc.function.arguments or ""
        if not calls:
            return
        calls = [c for _, c in sorted(calls.items())]
        messages.append({"role": "assistant", "content": text or None, "tool_calls": [
            {"id": c["id"] or f"call_{i}", "type": "function",
             "function": {"name": c["name"], "arguments": c["args"] or "{}"}}
            for i, c in enumerate(calls)]})
        for i, c in enumerate(calls):
            messages.append({"role": "tool", "tool_call_id": c["id"] or f"call_{i}",
                             "content": await tl.run(c["name"], c["args"])})


async def complete(messages: list[dict], max_tokens: int = 800,
                   temperature: float = 0.5) -> str:
    """Appel non-streaming (salutations, traductions de secours)."""
    resp = await _create_routed(messages=messages, temperature=temperature, max_tokens=max_tokens)
    return (resp.choices[0].message.content or "").strip()


def complete_sync(messages: list[dict], max_tokens: int = 800,
                  temperature: float = 0.5, whole: bool = False) -> str:
    """Version bloquante (résumés mémoire, scripts). Rien ne presse ici : le cerveau
    principal, plus soigneux, s'il est configuré ; sinon le cerveau choisi.
    whole=True : erreur si la réponse a été coupée par max_tokens (la réflexion des
    modèles « thinking » compte dans cette limite)."""
    brain = "main" if _configured("main") else _brain
    client = get_sync_client(brain)
    kwargs = dict(model=BRAINS[brain]["model"], messages=messages,
                  temperature=temperature, max_tokens=max_tokens)
    try:
        resp = client.chat.completions.create(**kwargs, **_extra(brain))
    except openai.BadRequestError as e:
        if not _drop_extra(brain, e):
            raise
        resp = client.chat.completions.create(**kwargs)
    if whole and resp.choices[0].finish_reason == "length":
        raise RuntimeError(f"réponse coupée à {max_tokens} jetons")
    return (resp.choices[0].message.content or "").strip()


def parse_emotion_tag(text: str) -> tuple[str | None, str]:
    """Extrait la balise d'émotion en tête '[joy]...' → (emotion, reste).

    Retourne (None, text) si aucune balise valide n'ouvre le texte.
    """
    m = _EMOTION_RE.match(text)
    if m:
        return m.group(1), text[m.end():]
    return None, text
