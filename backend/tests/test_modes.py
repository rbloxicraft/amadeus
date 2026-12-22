r"""Depuis backend : venv\Scripts\python -m unittest discover -s tests

Chaque mode importe sa configuration dans un processus neuf, avec des données
temporaires. Aucun modèle, compte Discord ou service distant n'est nécessaire.
"""
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


class Modes(unittest.TestCase):
    def test_isolation(self):
        with tempfile.TemporaryDirectory() as tmp:
            for mode in ("browser", "discord"):
                with self.subTest(mode=mode):
                    subprocess.run(
                        [sys.executable, "-m", "tests.test_modes", mode], check=True,
                        cwd=Path(__file__).resolve().parents[1],
                        env={**os.environ, "DATA_DIR": tmp, "AMADEUS_MODE": mode,
                             "BACKEND_PORT": "18642", "DISCORD_PORT": "18643"},
                    )
            root = Path(tmp)
            self.assertEqual((root / "memory_profile.md").read_text().strip(), "browser")
            self.assertEqual((root / "discord/memory_profile.md").read_text().strip(), "discord")
            self.assertFalse((root / "discord.json").exists())

    def check_mode(self, mode):
        from fastapi.testclient import TestClient
        from starlette.websockets import WebSocketDisconnect
        from app import main, memory, stt

        discord = mode == "discord"
        origin = "http://127.0.0.1:" + ("18643" if discord else "18642")
        self.assertTrue(main.CONFIG.local_origin(origin))
        client = TestClient(main.app, base_url=origin, client=("127.0.0.1", 55555))
        self.assertEqual(memory.get_profile(), "")
        self.assertEqual(client.put("/api/memory", json={"profile": mode}).status_code, 200)
        self.assertIn("admin.js" if discord else "app.js", client.get("/").text)
        for path in ("/admin", "/stage", "/api/discord/settings", "/api/discord/status"):
            self.assertEqual(client.get(path).status_code, 200 if discord else 404)
        self.assertEqual(client.post("/api/chat", json={
            "message": "test", "mode": "browser" if discord else "discord",
        }).status_code, 400)
        if discord:
            rules_url = "/api/discord/settings"
            original = client.get(rules_url).json()
            self.assertFalse(original["moderate_jabs"])
            self.assertEqual(original["strike_limit"], 2)
            self.assertEqual(original["repeat_action"], "mute")
            for bad in ({"strike_limit": 0}, {"repeat_limit": 1.5}, {"repeat_window_s": -1},
                        {"strike_action": "ban"}, {"mute_seconds": 9}, {"ban_count": "unknown"}):
                result = client.put(rules_url, json={"moderation": False, **bad})
                self.assertEqual(result.status_code, 422)
                self.assertEqual(client.get(rules_url).json(), original)
            changes = {"strike_limit": 3, "strike_action": "log", "repeat_action": "off",
                       "ban_phonetic": False, "ban_count": "occurrence", "moderate_insults": False,
                       "moderate_jabs": True}
            result = client.put(rules_url, json=changes)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(client.get(rules_url).json(), {**original, **changes})
            client.put("/api/discord/settings", json={"ban_words": ["mot-test"], "max_lines": 1})
            with self.assertRaises(WebSocketDisconnect):
                with client.websocket_connect("/ws/bot", headers={"origin": "https://example.org"}):
                    pass
            with client.websocket_connect("/ws/bot") as bot, client.websocket_connect(
                "/ws/stage", headers={"origin": origin}
            ) as stage:
                updated = bot.receive_json()["settings"]
                self.assertTrue(updated["moderate_jabs"])
                self.assertEqual(updated["max_lines"], 1)
                self.assertEqual(updated["strike_limit"], 3)
                self.assertNotIn("ban_words", stage.receive_json()["settings"])
                client.put(rules_url, json={"strike_limit": 4})
                self.assertEqual(bot.receive_json()["settings"]["strike_limit"], 4)
                self.assertNotIn("strike_limit", stage.receive_json()["settings"])
                for i in range(215):
                    bot.send_json({"type": "log", "text": str(i)})
                bot.send_json({"type": "subtitle", "fr": "test"})
                self.assertEqual(stage.receive_json()["fr"], "test")
                state = client.get("/api/discord/status?since=214").json()
                self.assertTrue(state["bot_connected"])
                self.assertEqual(state["log"], [{"text": "214"}])
                client.post("/api/discord/command", json={"action": "leave"})
                self.assertEqual(bot.receive_json()["action"], "leave")
                with patch.object(memory, "wipe") as wipe:
                    client.delete("/api/memory?keep_persona=true").raise_for_status()
                    wipe.assert_called_once_with(True)
                    self.assertEqual(bot.receive_json()["action"], "forget")

        messages = []

        async def answer(turn, **kwargs):
            messages.extend(turn)
            yield "[neutral]はい。 ||| Oui."

        with patch.object(main, "stream_chat", answer), patch.object(memory, "retrieve_relevant", return_value=[]), \
                patch.object(memory, "store_exchange"):
            body = {"session_id": "test", "message": "Salut", "mode": mode,
                    "speaker": "Max", "present": ["Lou"], "context": ["Lou: test"]}
            response = client.post("/api/chat", json=body)
            self.assertIn("event: done", response.text)
            history = main._session_view("test")[0]
            self.assertEqual(history[0]["content"], "Max: Salut" if discord else "Salut")
            self.assertEqual("Lou: test" in str(messages), discord)
            self.assertEqual("mot-test" in str(messages), discord)
            self.assertEqual("Discord voice channel" in messages[0]["content"], discord)

        with patch.object(memory, "retrieve_relevant", return_value=[{"user": "ancien"}]) as lookup:
            main._loading_memory.set()
            try:
                hits = main._retrieve_for("test", "Bonjour")
                self.assertEqual(lookup.called, not discord)
                self.assertEqual(bool(hits), not discord)
            finally:
                main._loading_memory.clear()
            self.assertEqual(main._retrieve_for("test", "Bonjour"), [{"user": "ancien"}])

        model = Mock()
        model.transcribe.return_value = ([SimpleNamespace(text="Salut")], SimpleNamespace(language="fr"))
        with patch.object(stt, "get_model", return_value=model):
            stt.transcribe_pcm(None, language="fr", names="Max")
            args = model.transcribe.call_args.kwargs
            self.assertEqual("Max" in args["initial_prompt"], discord)
            self.assertEqual("max_new_tokens" in args, discord)

    def test_fixed_profile(self):
        from app.memory import _split_fixed
        fixed, rest = _split_fixed("# MEMORY PROFILE\n\n## KURISU\nFiche\n\n## USER\nMax")
        self.assertEqual(fixed, "## KURISU\nFiche")
        self.assertEqual(rest, "## USER\nMax")


if __name__ == "__main__":
    Modes().check_mode(sys.argv[1])
