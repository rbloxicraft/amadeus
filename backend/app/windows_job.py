"""Groupe Windows privé à ce dossier, partagé par les deux lanceurs.

Les descendants héritent du job (Python, Node, FFmpeg et fenêtres dédiées).
Le panneau conserve le handle du groupe tant qu'il est ouvert. Aucun arrêt
par numéro de port, nom d'exécutable ou PID mémorisé.
"""
import ctypes
import hashlib
import os
from ctypes import wintypes
from pathlib import Path

_root = os.path.normcase(str(Path(__file__).resolve().parents[2]))
_name = "Local\\Amadeus-" + hashlib.sha256(_root.encode()).hexdigest()[:24]
_TERMINATE = 0x0008


def _function(name, result, *args):
    func = getattr(ctypes.WinDLL("kernel32", use_last_error=True), name)
    func.argtypes = args
    func.restype = result
    return func


if os.name == "nt":
    _create = _function("CreateJobObjectW", wintypes.HANDLE, ctypes.c_void_p, wintypes.LPCWSTR)
    _open = _function("OpenJobObjectW", wintypes.HANDLE, wintypes.DWORD, wintypes.BOOL, wintypes.LPCWSTR)
    _assign = _function("AssignProcessToJobObject", wintypes.BOOL, wintypes.HANDLE, wintypes.HANDLE)
    _terminate = _function("TerminateJobObject", wintypes.BOOL, wintypes.HANDLE, wintypes.UINT)
    _close = _function("CloseHandle", wintypes.BOOL, wintypes.HANDLE)
    _event = _function("CreateEventW", wintypes.HANDLE, ctypes.c_void_p, wintypes.BOOL,
                       wintypes.BOOL, wintypes.LPCWSTR)
    _set = _function("SetEvent", wintypes.BOOL, wintypes.HANDLE)
    _wait = _function("WaitForSingleObject", wintypes.DWORD, wintypes.HANDLE, wintypes.DWORD)


def request(mode: str) -> dict[str, int] | None:
    """Un double-clic envoie une demande au panneau existant ou crée le groupe.

    Les deux événements et le handle du job vivent jusqu'à la fin du processus.
    """
    events = {key: _event(None, False, False, f"{_name}-{key}") for key in ("browser", "discord", "desktop")}
    if not all(events.values()) or not _set(events[mode]):
        raise ctypes.WinError(ctypes.get_last_error())
    handle = _create(None, _name)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    if ctypes.get_last_error() == 183:  # ERROR_ALREADY_EXISTS
        _close(handle)
        for event in events.values():
            _close(event)
        return None
    if not _assign(handle, -1):  # pseudo-handle du processus courant
        raise ctypes.WinError(ctypes.get_last_error())
    return events


def requested(event: int) -> bool:
    return _wait(event, 0) == 0


def focus(pid: int) -> None:
    """Restaure la fenêtre dédiée au second lancement."""
    user = ctypes.windll.user32

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def visit(hwnd, _):
        owner = wintypes.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and user.IsWindowVisible(hwnd) and user.GetWindowTextLengthW(hwnd):
            if user.IsIconic(hwnd):
                user.ShowWindow(hwnd, 9)
            user.SetForegroundWindow(hwnd)
            return False
        return True

    user.EnumWindows(visit, 0)


def stop() -> None:
    handle = _open(_TERMINATE, False, _name)
    if not handle:
        if ctypes.get_last_error() == 2:  # ERROR_FILE_NOT_FOUND : déjà arrêté
            return
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        if not _terminate(handle, 0):
            raise ctypes.WinError(ctypes.get_last_error())
    finally:
        _close(handle)
