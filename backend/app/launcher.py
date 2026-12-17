"""Lanceur Windows commun. L'interface reste disponible pendant le chargement."""
import json
import os
import queue
import shutil
import socket
import subprocess
import sys
import threading
import time
import tkinter as tk
from pathlib import Path
from tkinter import messagebox
from urllib.error import URLError
from urllib.request import ProxyHandler, build_opener

from dotenv import dotenv_values

from . import windows_job

# Garder l'environnement d'origine : les clés du backend ne sont pas destinées
# aux processus de la voix, du navigateur ou de Discord.
_env = os.environ.copy()
os.environ["AMADEUS_MODE"] = "browser"
from .config import BACKEND_DIR, CONFIG, ROOT_DIR

BOT = ROOT_DIR / "discord-bot"
TTS = ROOT_DIR / "tts-server"
VOICE = TTS / "GPT-SoVITS"
DATA = CONFIG.DATA_DIR
HOST = "127.0.0.1"
PORTS = {"browser": CONFIG.BROWSER_PORT, "discord": CONFIG.DISCORD_PORT}
LABELS = {"browser": "Navigateur", "discord": "Discord"}
_http = build_opener(ProxyHandler({}))


def _read(url: str) -> bytes | None:
    try:
        # /api/health attend jusqu'à 2 s lorsque la voix locale n'est pas installée.
        with _http.open(url, timeout=5) as response:
            return response.read()
    except (OSError, URLError):
        return None


def _spawn(name, args, cwd, folder, **variables):
    log = folder / f"{name}.log"
    with log.open("wb") as stream:
        return subprocess.Popen(
            args, cwd=cwd, stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL if name == "client" else stream, stderr=stream,
            env={**_env, "PYTHONUTF8": "1", **variables}, creationflags=subprocess.CREATE_NO_WINDOW,
        )


def _check_port(port):
    with socket.socket() as sock:
        try:
            sock.bind((HOST, port))
        except OSError as exc:
            raise RuntimeError(f"Le port {port} est déjà utilisé. Aucun programme fermé.") from exc


def _browser():
    for folder in ("PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA"):
        if folder in _env:
            for path in ("Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"):
                exe = Path(_env[folder]) / path
                if exe.is_file():
                    return exe
    raise RuntimeError("Installe Edge ou Chrome pour ouvrir la fenêtre dédiée.")


def _prepare_discord(folder, status):
    node = shutil.which("node.exe")
    if not node:
        raise RuntimeError("Installe Node.js pour utiliser Discord.")
    env_file = BOT / ".env"
    if not env_file.exists():
        shutil.copyfile(BOT / ".env.example", env_file)
    if not (dotenv_values(env_file, encoding="utf-8-sig").get("DISCORD_USER_TOKEN") or "").strip():
        raise RuntimeError(r"Compte Discord non configuré. Consulte DISCORD.md et discord-bot\.env.")
    if not (BOT / "node_modules").is_dir():
        status("Installation des modules Discord…")
        npm = shutil.which("npm.cmd")
        if not npm or _spawn("npm", [npm, "ci", "--no-audit", "--no-fund"], BOT, folder).wait():
            raise RuntimeError(r"Installation de Discord impossible. Consulte data\discord\npm.log.")
    return node


class Services:
    def __init__(self):
        self.lock = threading.Lock()
        self.voice = None
        self.backends = {}
        self.client = None
        self.windows = {}

    def _voice(self):
        python = VOICE / "venv/Scripts/python.exe"
        if not python.is_file() or CONFIG.TTS_URL != f"http://{HOST}:9880":
            return None
        if self.voice is None or self.voice.poll() is not None:
            _check_port(9880)
            self.voice = _spawn("voice", [python, "api_v2.py", "-a", HOST, "-p", "9880"],
                                VOICE, DATA, PATH=f"{TTS / 'ffmpeg-shared/bin'};{_env['PATH']}")
        return self.voice

    def start(self, mode, status):
        discord = mode == "discord"
        folder = DATA / "discord" if discord else DATA
        folder.mkdir(parents=True, exist_ok=True)
        url = f"http://{HOST}:{PORTS[mode]}"
        browser = _browser()
        node = _prepare_discord(folder, status) if discord else None
        status("Démarrage des services…")
        with self.lock:
            backend = self.backends.get(mode)
            need_backend = backend is None or backend.poll() is not None
            if need_backend:
                _check_port(PORTS[mode])
            voice = self._voice()
            if need_backend:
                backend = _spawn("backend", [sys.executable, "-m", "app.main"],
                                 BACKEND_DIR, folder, AMADEUS_MODE=mode)
                self.backends[mode] = backend

        deadline = time.monotonic() + 240
        ready = False
        while True:
            if backend.poll() is not None:
                raise RuntimeError(f"Le serveur s’est arrêté. Consulte {folder / 'backend.log'}.")
            if not ready:
                health = _read(url + "/api/health")
                ready = bool(health) and json.loads(health).get("mode") == mode
            if ready and (voice is None or voice.poll() is not None or _read(CONFIG.TTS_URL + "/docs")):
                break
            if time.monotonic() > deadline:
                if not ready:
                    raise RuntimeError(f"Le serveur ne répond pas. Consulte {folder / 'backend.log'}.")
                break  # la voix de secours reste disponible
            status("Chargement de la voix…" if ready else "Chargement de la mémoire…")
            time.sleep(0.5)

        if discord and (self.client is None or self.client.poll() is not None):
            status("Connexion du client Discord…")
            self.client = _spawn("client", [node, BOT / "amadeus-client.mjs"], BOT, folder,
                                 AMADEUS_API=url, AMADEUS_DATA_DIR=str(folder),
                                 PATH=f"{TTS / 'ffmpeg-shared/bin'};{_env['PATH']}")
            deadline = time.monotonic() + 90
            while not json.loads(_read(url + "/api/discord/status") or b"{}").get("bot_connected"):
                if self.client.poll() is not None or time.monotonic() > deadline:
                    raise RuntimeError(f"Client Discord indisponible. Consulte {folder / 'client.log'}.")
                time.sleep(0.5)

        # Un profil réservé à cette fenêtre garantit que l'arrêt épargne les onglets personnels.
        page = url + ("/admin" if discord else "/")
        window = self.windows.get(mode)
        if window is None or window.poll() is not None:
            self.windows[mode] = subprocess.Popen(
                [browser, f"--app={page}", f"--user-data-dir={folder / 'interface'}",
                 "--no-first-run", "--no-default-browser-check", "--disable-background-mode"],
                env=_env, creationflags=subprocess.CREATE_NO_WINDOW,
            )
        status("En ligne")


def panel(events):
    root = tk.Tk()
    root.title("Amadeus")
    root.resizable(False, False)
    root.configure(bg="#14161a", padx=22, pady=18)
    tk.Label(root, text="A M A D E U S", fg="#ffb448", bg="#14161a",
             font=("Segoe UI", 13, "bold")).pack(anchor="w", pady=(0, 8))
    rows = tk.Frame(root, bg="#14161a")
    rows.pack(fill="x")
    tk.Button(root, text="Tout fermer", command=windows_job.stop, bg="#f5a631", fg="#17120d",
              activebackground="#ffc16a", relief="flat", cursor="hand2", font=("Segoe UI", 11, "bold"),
              width=32, pady=6).pack(fill="x", pady=(16, 0))
    root.protocol("WM_DELETE_WINDOW", windows_job.stop)
    services = Services()
    labels = {}
    updates = queue.Queue()
    busy = set()

    def launch(mode):
        try:
            services.start(mode, lambda msg: updates.put((mode, msg, None)))
        except Exception as exc:
            updates.put((mode, "Échec du démarrage", str(exc)))
        finally:
            updates.put((mode, None, None))

    def poll():
        for mode, event in events.items():
            if windows_job.requested(event) and mode not in busy:
                if mode not in labels:
                    labels[mode] = tk.Label(rows, bg="#14161a", fg="#e7e9ec", font=("Segoe UI", 10))
                    labels[mode].pack(anchor="w")
                busy.add(mode)
                threading.Thread(target=launch, args=(mode,), daemon=True).start()
        while not updates.empty():
            mode, msg, error = updates.get()
            if msg is None:
                busy.discard(mode)
                continue
            labels[mode].configure(text=f"{LABELS[mode]}   ·   {msg}")
            if error:
                messagebox.showerror("Amadeus", error, parent=root)
        root.after(200, poll)

    poll()
    root.mainloop()


if __name__ == "__main__":
    try:
        action = sys.argv[1]
        if action == "stop":
            windows_job.stop()
        elif events := windows_job.request(action):
            panel(events)
    except Exception as exc:
        messagebox.showerror("Amadeus", str(exc))
        sys.exit(1)
