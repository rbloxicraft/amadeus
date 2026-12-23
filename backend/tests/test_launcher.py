"""Vérifie l'arrêt commun dans un groupe Windows exclusivement réservé au test."""
import os
import subprocess
import sys
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch


@unittest.skipUnless(os.name == "nt", "Lanceurs Windows")
class Launcher(unittest.TestCase):
    def test_dashboard_power(self):
        worker = """
from app.launcher import Services
from unittest.mock import patch
s = Services()
with patch.object(s, '_dashboard'), patch.object(s, '_window'), patch('threading.Thread') as thread:
    s.start('desktop', print)
    thread.assert_not_called()
    assert s.power['phase'] == 'off'
    assert s.switch('start')['phase'] == 'starting'
    s.switch('start')
    thread.assert_called_once()
    assert s.switch('stop')['phase'] == 'stopping' and s.cancel.is_set()
    s.switch('start')
    thread.assert_called_once()
"""
        subprocess.run([sys.executable, "-c", worker], check=True,
                       cwd=Path(__file__).resolve().parents[1])

    def test_second_launch_and_stop(self):
        from app import windows_job

        # Le groupe du vrai panneau ne doit jamais être touché, même si Amadeus tourne.
        name = "Local\\Amadeus-test-" + uuid.uuid4().hex
        worker = """
import sys, time
from app import windows_job as job
job._name = sys.argv[1]
events = job.request("browser")
assert job.requested(events["browser"])
print("browser", flush=True)
deadline = time.monotonic() + 5
while not job.requested(events["discord"]):
    assert time.monotonic() < deadline
    time.sleep(0.02)
print("discord", flush=True)
time.sleep(10)
"""
        with patch.object(windows_job, "_name", name):
            with subprocess.Popen([sys.executable, "-c", worker, name], stdout=subprocess.PIPE,
                                  text=True, cwd=Path(__file__).resolve().parents[1]) as proc:
                try:
                    self.assertEqual(proc.stdout.readline().strip(), "browser")
                    self.assertIsNone(windows_job.request("discord"))
                    self.assertEqual(proc.stdout.readline().strip(), "discord")
                    windows_job.stop()
                    self.assertEqual(proc.wait(timeout=5), 0)
                    windows_job.stop()  # déjà arrêté
                finally:
                    if proc.poll() is None:
                        proc.kill()
