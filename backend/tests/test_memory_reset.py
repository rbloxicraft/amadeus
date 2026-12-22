"""Le nettoyage ne doit jamais recréer les souvenirs d'un ancien tour."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from app import memory, discord_api
from app.config import CONFIG


class MemoryReset(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for mock in (
            patch.object(CONFIG, "DATA_DIR", Path(tmp.name)),
            patch.object(CONFIG, "DISCORD", True),
            patch.object(memory, "_collection", Mock()),
            patch.object(memory, "_client", Mock()),
            patch.object(memory, "_generation", 0),
            patch.object(memory, "_exchange_count", 1),
            patch.object(memory, "_pending_exchanges", [{"user": "ancien"}]),
        ):
            mock.start()
            self.addCleanup(mock.stop)
        self.fixed = "# MEMORY PROFILE\n\n## KURISU\nFiche"
        memory.save_profile(self.fixed + "\n\n## USER\nAncien souvenir")

    def test_clean_during_embedding(self):
        def reset_while_embedding(_):
            memory.wipe(True)
            return [[1]]

        with patch.object(memory, "_embed", side_effect=reset_while_embedding):
            memory.store_exchange("Max: test", "Oui")
        memory._client.delete_collection.assert_called_once_with("amadeus_memories")
        self.assertIsNone(memory._collection)
        self.assertEqual(memory.get_profile(), self.fixed)
        self.assertFalse(memory._pending_exchanges)
        self.assertEqual(memory._exchange_count, 0)
        with patch.object(memory, "_embed") as embed:
            memory.store_exchange("autre", "ancien", 0)
            embed.assert_not_called()

    def test_clean_during_summary(self):
        def clean(*args, **kwargs):
            memory.wipe(True)
            return "Ancien souvenir"

        with patch("app.llm.complete_sync", side_effect=clean):
            memory._update_profile([], memory.generation())
        self.assertEqual(memory.get_profile(), self.fixed)

    def test_summary_without_headings_never_becomes_persona(self):
        with patch("app.llm.complete_sync", return_value="- souvenir sans titre"):
            memory._update_profile([], memory.generation())
        self.assertIn("souvenir sans titre", memory.get_profile())
        memory.wipe(True)
        self.assertEqual(memory.get_profile(), self.fixed)

    def test_failed_summary_after_wipe(self):
        def fail(*args, **kwargs):
            memory.wipe()
            raise RuntimeError()

        with patch("app.llm.complete_sync", side_effect=fail), self.assertLogs("amadeus.memory", "ERROR"):
            memory._update_profile([{"user": "test", "kurisu": "oui", "ts": "hier"}], memory.generation())
        self.assertFalse(memory._pending_exchanges)
        self.assertEqual(memory.get_profile(), "")

    def test_context_limit_including_zero(self):
        body = {"context": ["ancien", "dernier"]}
        for size in (0, 1):
            with patch.object(discord_api.discord_cfg, "load", return_value={
                    "max_lines": 2, "ban_words": [], "context_lines": size}):
                _, _, prompt = discord_api.voice_prompt("", "question", body)
                self.assertNotIn("ancien", prompt)
                self.assertEqual("dernier" in prompt, bool(size))
