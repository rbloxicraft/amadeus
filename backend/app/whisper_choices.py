"""Modèles multilingues autorisés par le sélecteur du salon Discord."""
import subprocess
from pathlib import Path

from .config import CONFIG

MODELS = {
    "tiny": "Tiny · minimal",
    "base": "Base · léger",
    "small": "Small · économe",
    "medium": "Medium · intermédiaire",
    "large-v3-turbo": "Large V3 Turbo · rapide",
    "large-v3": "Large V3 · précision",
}
_PREFERENCE = CONFIG.DATA_DIR / "whisper-model.txt"


def selected():
    if CONFIG.DISCORD:
        try:
            name = _PREFERENCE.read_text("utf-8").strip()
            if name in MODELS:
                return name
        except (OSError, ValueError):
            pass
    return CONFIG.STT_MODEL


def remember(name):
    tmp = _PREFERENCE.with_suffix(".tmp")
    tmp.write_text(name, encoding="utf-8")
    tmp.replace(_PREFERENCE)


def cached(name):
    from faster_whisper.utils import download_model

    try:
        folder = Path(download_model(name, local_files_only=True))
        if all((folder / f).is_file() for f in ("model.bin", "config.json", "tokenizer.json")):
            return str(folder)
    except (OSError, ValueError):
        pass
    return None


def prepare(name):
    from faster_whisper.utils import download_model

    return cached(name) or download_model(name)


def vram():
    """Consommation globale du premier GPU NVIDIA, en Mio."""
    try:
        result = subprocess.run(
            ["nvidia-smi", "-i", "0", "--query-gpu=memory.used,memory.total",
             "--format=csv,noheader,nounits"], capture_output=True, timeout=2, check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        used, total = map(int, result.stdout.strip().split(b","))
        return {"used": used, "total": total}
    except (OSError, ValueError, subprocess.SubprocessError):
        return None
