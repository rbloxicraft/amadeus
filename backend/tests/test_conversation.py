"""Répliques courtes, mémoire nominative et isolation entre serveurs."""
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from app import members, discord_api, tools, persona
from app.config import CONFIG
from app.dialogue import LineParser


class Conversation(unittest.TestCase):
    def test_gel_banana_reference(self):
        for text in ("T'as envie de déguster une banane gelée avec moi Amadeus ?",
                     "La gel banane verte", "La gel-banane", "La banane dans le micro-ondes",
                     "Elle retourne sur le régime de bananes", "Gelbana", "ゲルバナ"):
            self.assertIn("PhoneWave", persona.lab_reference(text), text)
        for text in ("Une recette de smoothie à la banane gelée ?", "Je mange une banane",
                     "Tu préfères le thé ?", "Une glace à la banane verte"):
            self.assertEqual(persona.lab_reference(text), "", text)

    def test_direct_weather_questions(self):
        self.assertEqual(tools.weather_city("Amadeus, quel temps fait-il à Paris ?"), "Paris")
        self.assertEqual(tools.weather_city("Il fait quel temps à Lyon demain ?"), "Lyon")
        self.assertEqual(tools.weather_city("La météo ?"), "")
        for text in ("Je parle de météo", "La météo à Paris et à Lyon ?", "Et demain ?", "La météo à New York ?"):
            self.assertIsNone(tools.weather_city(text))

    def test_limit(self):
        for text, expected in (("Salut !", 1), ("Pourquoi le ciel est bleu ?", 2),
                               ("Comment ça va ?", 1), ("Explique-moi la gravité", 2)):
            self.assertEqual(discord_api.reply_plan({"message": text}, {"max_lines": 2}), expected)
        self.assertEqual(discord_api.reply_plan({"message": "Pourquoi ?", "spontaneous": True}, {"max_lines": 3}), 1)

    def test_short_questions_are_not_cut_off(self):
        for text in ("Et toi ?", "Tu m’as manqué.", "T’en penses quoi ?", "Tu te souviens de moi ?",
                     "Pourquoi ?", "Christina !", "Salut, j’ai eu mon diplôme !", "Ça va et toi ?"):
            with self.subTest(text=text):
                self.assertEqual(discord_api.reply_plan({"message": text}, {"max_lines": 3}), 3)
                self.assertEqual(discord_api.reply_plan({"message": text}, {"max_lines": 1}), 1)

    def test_brief_exchanges(self):
        for text in ("Merci beaucoup !", "Salut, Amadeus !", "Tu m’entends bien ?", "Ça va ?",
                     "Explique-moi ça en une phrase", "Fais court, tu en penses quoi ?"):
            with self.subTest(text=text):
                self.assertEqual(discord_api.reply_plan({"message": text}, {"max_lines": 4}), 1)

    def test_incremental(self):
        parser = LineParser(False, max_lines=1)
        events = parser.feed("[joy]うん。 |||")
        self.assertEqual(sum(e["type"] == "say" for e in events), 1)
        events = parser.feed(" Oui.\n[neutral]またね。 ||| Au revoir.\n") + parser.finish()
        self.assertNotIn("say", [e["type"] for e in events])
        self.assertEqual(parser.reply, "Oui.")
        self.assertNotIn("またね", parser.formatted())

    def test_one_sentence_per_line(self):
        parser = LineParser(False, max_lines=1)
        events = parser.feed("[joy]私？ドクペよ。 ||| Moi ? Dr Pepper.") + parser.finish()
        self.assertEqual([e["ja"] for e in events if e["type"] == "say"], ["ドクペよ。"])
        self.assertEqual(parser.reply, "Dr Pepper.")
        self.assertEqual(parser.first_emotion, "joy")

    def test_browser_and_long_replies(self):
        for limit in (None, 2):
            parser = LineParser(False, max_lines=limit)
            parser.feed("[joy]そう。 ||| Oui.\n[neutral]またね。 ||| Au revoir.")
            parser.finish()
            self.assertEqual(parser.reply, "Oui.\nAu revoir.")

    def test_identity(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(CONFIG, "DATA_DIR", Path(tmp)):
            a, b = members.key("1", "123"), members.key("1", "456")
            self.assertFalse(members.key("1", "ssrc:99"))
            members.change(a, "Alex", message="Amadeus, j’aime le piano.")
            members.change(b, "Alex", message="Ma couleur préférée est le bleu.")
            members.change(a, "Nouveau nom", message="Merci !")
            members.change(a, "Nouveau nom", message="Merci !")
            self.assertEqual(members.profiles("1")["123"]["affinity"], 2)
            self.assertIn("piano", members.hint(a))
            self.assertNotIn("piano", members.hint(b))
            self.assertIn("bleu", members.hint(b))
            self.assertFalse(members.hint(members.key("2", "123")))
            members.change(a, "Alex", penalty=True)
            self.assertEqual(members.profiles("1")["123"]["affinity"], -2)
            members.clear()
            self.assertEqual(members.profiles("1"), {})
