"""Tests hors ligne du sélecteur et des faux appels Discord."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import numpy as np

from app import stt, whisper_choices as choices
from app.config import CONFIG


@patch.object(CONFIG, "DISCORD", True)
class WhisperChoices(unittest.TestCase):
    def test_silence_and_prompt_echo(self):
        model = Mock()
        result = stt._transcribe(model, np.zeros(16000), language="fr", names="Amadeus",
                                 vad=True, partial=False)
        self.assertEqual(result["text"], "")
        model.transcribe.assert_not_called()
        prompt = stt._prompt("fr", "Amadeus, Kurisu, Alex")
        self.assertNotIn("parle", prompt)
        for text in ("parle à Amadeus,", "On parle à Amadeus.", "Parle à Amadeus, parle à Amadeus !",
                     "Amadeus, Kurisu, Alex."):
            self.assertEqual(stt._discord_text(text, prompt), "")
        for text in ("Amadeus ?", "On parle à Amadeus de quoi ?", "Amadeus, tu m’entends ?"):
            self.assertEqual(stt._discord_text(text, prompt), text)

    def test_selection_persisted_after_loading_only(self):
        old, new = Mock(), Mock()
        with tempfile.TemporaryDirectory() as folder, \
                patch.object(choices, "_PREFERENCE", Path(folder) / "model.txt"), \
                patch.object(choices, "prepare", return_value="local"), \
                patch.object(stt, "_model", old), patch.object(stt, "_model_name", "base"), \
                patch.object(stt, "_load", return_value=new) as load:
            stt.switch_model("small")
            old.model.unload_model.assert_called_once()
            self.assertEqual(choices.selected(), "small")
            self.assertIs(stt.get_model(), new)
            load.side_effect = RuntimeError("mémoire insuffisante")
            with self.assertRaises(RuntimeError):
                stt.switch_model("large-v3")
            new.model.load_model.assert_called_once()
            self.assertEqual(choices.selected(), "small")
            self.assertEqual(stt.model_status()["model"], "small")
            self.assertIsNone(stt.model_status()["switching"])
            with self.assertRaises(ValueError):
                stt.switch_model("../autre")
            with patch.object(CONFIG, "DISCORD", False):
                self.assertEqual(choices.selected(), CONFIG.STT_MODEL)

    def test_failed_download_leaves_previous_model_running(self):
        old = Mock()
        with patch.object(choices, "prepare", side_effect=OSError("hors ligne")), \
                patch.object(stt, "_model", old), patch.object(stt, "_model_name", "base"):
            with self.assertRaises(OSError):
                stt.switch_model("large-v3")
            old.model.unload_model.assert_not_called()
            self.assertEqual(stt.model_status()["model"], "base")
