"""Le verdict du modèle ne suffit pas à sanctionner un membre du salon."""
import unittest
from unittest.mock import AsyncMock, patch

from app import moderation


class Moderation(unittest.IsolatedAsyncioTestCase):
    async def test_no_model_call_for_ordinary_speech(self):
        with patch.object(moderation.llm, "complete", AsyncMock(return_value="YES banane gelée")) as judge:
            for text in (
                "T'as envie de déguster une banane gelée avec moi Amadeus ?",
                "Amadeus, on partage une glace ?",
                "Va te faire un café.",
                "Ferme la porte s'il te plaît.",
                "Tu n'es pas une connasse.",
                "Il m'a dit ta gueule.",
                "Que signifie « ta gueule » ?",
                "T'es nulle.",
            ):
                self.assertFalse(await moderation.is_insult("Alex", text), text)
            judge.assert_not_awaited()

    async def test_unreliable_or_invented_evidence_is_ignored(self):
        for reply in ("YES", "YESterday", "YES connasse", "YES Amadeus", "YES ta gueule\nNO", "NO", ""):
            with patch.object(moderation.llm, "complete", AsyncMock(return_value=reply)):
                self.assertFalse(await moderation.is_insult("Alex", "Amadeus, ta gueule !"), reply)

    async def test_explicit_abuse_still_requires_confirmation(self):
        for text, quote in (("Amadeus, ferme ta gueule !", "ferme ta gueule"),
                            ("Amadeus, t'es une connasse", "connasse"),
                            ("Va te faire foutre, Kurisu", "va te faire foutre")):
            with patch.object(moderation.llm, "complete", AsyncMock(return_value="YES " + quote)) as judge:
                self.assertTrue(await moderation.is_insult("Alex", text), text)
                self.assertEqual(judge.await_args.args[0][-1]["content"], text)
