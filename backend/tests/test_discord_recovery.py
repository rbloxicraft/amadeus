"""Vérifie les relais du vocal sans GPU ni appels externes."""
import asyncio
import threading
import unittest
from unittest.mock import AsyncMock, patch

import httpx
import openai
from fastapi import HTTPException

from app import discord_api, llm, stt, tts
from app.config import CONFIG


class Recovery(unittest.IsolatedAsyncioTestCase):
    async def test_synthesis_gets_gpu_while_local_cpu_model_listens(self):
        transcriber = discord_api._Transcriber()
        with patch.object(stt, "on_gpu", return_value=True), \
                patch.object(stt, "fast_backup_ready", True), \
                patch.object(stt, "transcribe_pcm", return_value="gpu") as primary, \
                patch.object(stt, "transcribe_backup", return_value="cpu") as backup, \
                patch.object(discord_api._hub, "note") as note:
            self.assertEqual(await transcriber.run("a", "fr", "Max", synthesizing=True), "cpu")
            backup.assert_called_once_with("a", language="fr", names="Max")
            primary.assert_not_called()
            self.assertEqual(await transcriber.run("b", "fr", ""), "gpu")
            with patch.object(stt, "fast_backup_ready", False):
                self.assertEqual(await transcriber.run("c", "fr", "", synthesizing=True), "gpu")
            note.assert_not_called()

    async def test_gpu_blocked_then_recovered(self):
        transcriber = discord_api._Transcriber()
        release = threading.Event()

        def gpu(pcm, **kwargs):
            release.wait(timeout=3)
            return "gpu-" + pcm

        def cpu(pcm, **kwargs):
            return "cpu-" + pcm

        with patch.object(stt, "on_gpu", return_value=True), \
                patch.object(stt, "transcribe_pcm", side_effect=gpu) as primary, \
                patch.object(stt, "transcribe_backup", side_effect=cpu), \
                patch.object(discord_api._hub, "note") as note:
            try:
                self.assertEqual(await transcriber.run("a", "fr", "", gpu_timeout=0.02), "cpu-a")
                self.assertEqual(await transcriber.run("b", "fr", ""), "cpu-b")
                self.assertEqual(primary.call_count, 1)
            finally:
                release.set()
            await asyncio.wait_for(transcriber.primary, 1)
            self.assertEqual(await transcriber.run("c", "fr", ""), "gpu-c")
            self.assertEqual(note.call_count, 2)

    async def test_no_backlog_if_both_models_stall(self):
        transcriber = discord_api._Transcriber()
        release = threading.Event()

        def wait(*args, **kwargs):
            release.wait(timeout=3)

        with patch.object(stt, "on_gpu", return_value=True), \
                patch.object(stt, "transcribe_pcm", side_effect=wait) as gpu, \
                patch.object(stt, "transcribe_backup", side_effect=wait) as cpu, \
                patch.object(discord_api._hub, "note"):
            try:
                for phrase in ("a", "b"):
                    with self.assertRaises(HTTPException) as error:
                        await transcriber.run(phrase, "fr", "", gpu_timeout=0.02, cpu_timeout=0.02)
                    self.assertEqual(error.exception.status_code, 503)
            finally:
                release.set()
            await asyncio.gather(transcriber.primary, transcriber.backup)
            self.assertEqual((gpu.call_count, cpu.call_count), (1, 1))

    @patch.object(CONFIG, "DISCORD", True)
    def test_voice_timeout_before_first_sample_allows_fallback(self):
        class StalledAudio(httpx.SyncByteStream):
            def __iter__(self):
                yield b"RIFF" + bytes(32) + b"data" + bytes(4)
                raise httpx.ReadTimeout("no samples")

        response = httpx.Response(200, stream=StalledAudio())
        with patch.object(tts, "_gs_down_until", 0), patch.object(tts._http, "send", return_value=response):
            self.assertIsNone(tts.open_stream("テスト", "neutral"))
            self.assertTrue(response.is_closed)
            self.assertFalse(tts._gs_available())
            self.assertIsNone(tts.cached("テスト", "neutral"))

    @patch.object(CONFIG, "DISCORD", True)
    async def test_insufficient_balance_skips_unavailable_provider(self):
        response = httpx.Response(402, request=httpx.Request("POST", "https://example.org"))
        error = openai.APIStatusError("Insufficient Balance", response=response, body=None)
        calls = AsyncMock(side_effect=[error, "reply", "moderation"])
        with patch.object(llm, "_brain", "deepseek"), patch.object(llm, "_cooldown_until", {}), \
                patch.object(llm, "_configured", return_value=True), patch.object(llm, "_create", calls):
            self.assertEqual(await llm._create_routed(stream=True), "reply")
            self.assertEqual(await llm._create_routed(), "moderation")
            self.assertEqual([call.args[0] for call in calls.await_args_list],
                             ["deepseek", "main", "main"])

    async def test_unrelated_error_is_not_rerouted(self):
        response = httpx.Response(400, request=httpx.Request("POST", "https://example.org"))
        error = openai.BadRequestError("Bad request", response=response, body=None)
        with patch.object(llm, "_create", AsyncMock(side_effect=error)) as calls:
            with self.assertRaises(openai.BadRequestError):
                await llm._create_routed()
            self.assertEqual(calls.await_count, 1)
