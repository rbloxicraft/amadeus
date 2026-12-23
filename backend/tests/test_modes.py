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
            power = "/api/discord/power"
            headers = {"origin": origin}
            self.assertIn('id="power"', client.get("/admin").text)
            self.assertEqual(client.post(power, json={"action": "start"}, headers=headers).status_code, 503)
            launcher = Mock(power={"phase": "off", "message": ""})
            launcher.switch.return_value = {"phase": "stopping", "message": "Arrêt en cours…"}
            main.app.state.launcher = launcher
            try:
                self.assertEqual(client.get("/api/discord/status").json()["power"], launcher.power)
                for bad in ({}, {"origin": "https://example.org"}, {**headers, "host": "example.org"}):
                    self.assertEqual(client.post(power, json={"action": "stop"}, headers=bad).status_code, 403)
                self.assertEqual(client.post(power, json={"action": "other"}, headers=headers).status_code, 422)
                launcher.switch.assert_not_called()
                with client.websocket_connect("/ws/bot") as bot:
                    bot.receive_json()
                    self.assertEqual(client.post(power, json={"action": "stop"}, headers=headers).status_code, 200)
                    self.assertEqual(bot.receive_json(), {"type": "shutdown"})
                    launcher.switch.assert_called_once_with("stop")
            finally:
                del main.app.state.launcher
            with patch.object(stt, "partials_enabled", return_value=False), patch.object(stt, "decode") as decode:
                result = client.post("/api/stt", files={"audio": ("voice.wav", b"wav")}, data={"early": "true"})
                self.assertEqual(result.json(), {"deferred": True})
                decode.assert_not_called()
            with patch.object(stt, "partials_enabled", return_value=True), \
                    patch.object(stt, "decode", return_value="pcm"), \
                    patch.object(main.discord_api.transcriber, "run", return_value={"text": "test"}) as run:
                audio = {"audio": ("voice.wav", b"wav")}
                with patch.object(main._gs_lock, "locked", return_value=True):
                    self.assertTrue(client.post("/api/stt", files=audio, data={"early": "true"}).json()["deferred"])
                    run.assert_not_called()
                    self.assertEqual(client.post("/api/stt", files=audio).json(), {"text": "test"})
                self.assertEqual(client.post("/api/stt", files=audio, data={"early": "true"}).json(), {"text": "test"})
                self.assertEqual(run.await_count, 2)
            rules_url = "/api/discord/settings"
            original = client.get(rules_url).json()
            self.assertFalse(original["moderate_jabs"])
            self.assertEqual(original["strike_limit"], 2)
            self.assertEqual(original["repeat_action"], "mute")
            for bad in ({"follow_seconds": -1}, {"follow_seconds": 121}, {"strike_limit": 0}, {"repeat_limit": 1.5}, {"repeat_window_s": -1},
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

        if discord:
            async def weather_answer(turn, **kwargs):
                self.assertFalse(kwargs["tools"])
                self.assertIn("weather-test", str(turn))
                yield "[neutral]晴れよ。 ||| Il fait beau."

            with patch.object(main.tools, "run", return_value="weather-test") as weather, \
                    patch.object(main, "stream_chat", weather_answer), patch.object(memory, "store_exchange"):
                request = {**body, "session_id": "weather", "message": "Amadeus, quel temps fait-il à Paris ?"}
                response = client.post("/api/chat", json=request)
                self.assertIn("event: done", response.text)
                weather.assert_awaited_once_with("get_weather", '{"city": "Paris"}')
                self.assertNotIn("weather-test", str(main._session_view("weather")[0]))
            with patch.object(main.tools, "run") as weather, patch.object(main, "stream_chat", answer):
                client.post("/api/chat", json={**request, "check_address": True})
                weather.assert_not_called()
            self.check_members_and_vision(client, main, memory)

        model = Mock()
        model.transcribe.return_value = ([SimpleNamespace(text="Salut")], SimpleNamespace(language="fr"))
        with patch.object(stt, "get_model", return_value=model):
            stt.transcribe_pcm(None, language="fr", names="Max")
            args = model.transcribe.call_args.kwargs
            self.assertEqual("Max" in args["initial_prompt"], discord)
            self.assertEqual("max_new_tokens" in args, discord)

    def check_members_and_vision(self, client, main, memory):
        cfg = "/api/discord/settings"
        url = "/api/discord/members"
        client.put(cfg, json={"guild_id": "100", "max_lines": 2}).raise_for_status()
        body = {"session_id": "same-room", "message": "Tu te souviens de moi ?", "mode": "discord",
                "speaker": "Alex", "speaker_id": "1"}
        frame = "data:image/jpeg;base64,/9j/AAA="
        self.assertEqual(client.post("/api/chat", json={**body, "frame": frame}).status_code, 422)
        self.assertEqual(client.post("/api/chat", json={**body, "spontaneous": True}).status_code, 409)
        self.assertEqual(client.put(cfg, json={"vision_enabled": "false"}).status_code, 422)
        client.put(cfg, json={"vision_enabled": True, "spontaneous": True}).raise_for_status()
        seen = []

        async def answer(messages, **kwargs):
            seen.append(str(messages))
            yield "[joy]はい。 ||| Oui.\n[neutral]いいえ。 ||| Non."

        with patch.object(main, "stream_chat", answer), patch.object(main.llm, "stream_vision", answer), \
                patch.object(memory, "_embed", return_value=[[0.5, 0.9]]):
            for who, game in (("1", "Mario"), ("2", "Sonic")):
                memory.store_exchange(f"Alex: je joue à {game}.", "OK", identity="100/" + who)
            self.assertEqual(len(memory.retrieve_relevant("jeu", identity="100/1")), 1)
            with patch.object(memory, "store_exchange"):
                for who, game, other in (("1", "Mario", "Sonic"), ("2", "Sonic", "Mario")):
                    r = client.post("/api/chat", json={**body, "speaker_id": who})
                    self.assertEqual(r.text.count("event: say"), 2)
                    self.assertIn(game, seen[-1])
                    self.assertNotIn(other, seen[-1])
                async def pass_turn(messages, **kwargs):
                    self.assertIn("[PASS]", messages[-1]["content"])
                    for token in ("  [", "PA", "SS]", "[joy]はい。 ||| Oui."):
                        yield token

                sid = "same-room:100/1"
                before = main._session_view(sid)
                with patch.object(main, "stream_chat", pass_turn), patch.object(memory, "store_exchange") as archive:
                    skip = client.post("/api/chat", json={**body, "check_address": True, "message": "Tu me couvres ?"})
                    self.assertTrue(skip.text.startswith("event: skip"))
                    self.assertNotIn("event: say", skip.text)
                    self.assertNotIn("event: done", skip.text)
                    self.assertEqual(main._session_view(sid), before)
                    archive.assert_not_called()
                follow = client.post("/api/chat", json={**body, "check_address": True, "message": "Et pourquoi ?"})
                self.assertIn("event: say", follow.text)
                self.assertIn("[PASS]", seen[-1])
                greeting = client.post("/api/chat", json={**body, "message": "Salut, Amadeus !"})
                self.assertNotIn("[PASS]", seen[-1])
                self.assertEqual(greeting.text.count("event: say"), 1)
                self.assertNotIn("Non.", greeting.text)
                client.post("/api/chat", json={**body, "frame": frame, "context": ["SECRET"]})
                self.assertIn(frame, seen[-1])
                self.assertNotIn("SECRET", seen[-1])
                self.assertNotIn("Mario", seen[-1])
            self.assertEqual(len(client.get(url).json()["members"]), 2)
            edit = {"guild": "100", "affinity": 55, "facts": [], "notes": "Test"}
            client.put(url + "/1", json=edit).raise_for_status()
            self.assertEqual(client.get(url).json()["members"]["1"]["affinity"], 55)
            client.delete("/api/memory?keep_persona=true").raise_for_status()
            self.assertFalse(client.get(url).json()["members"])
            self.assertEqual(memory.stats()["exchanges"], 0)
            memory.save_profile("discord")

    def test_fixed_profile(self):
        from app.memory import _split_fixed
        fixed, rest = _split_fixed("# MEMORY PROFILE\n\n## KURISU\nFiche\n\n## USER\nMax")
        self.assertEqual(fixed, "## KURISU\nFiche")
        self.assertEqual(rest, "## USER\nMax")


if __name__ == "__main__":
    Modes().check_mode(sys.argv[1])
