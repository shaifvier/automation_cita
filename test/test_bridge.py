import importlib.util
import pathlib
import subprocess
import unittest
from types import SimpleNamespace
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('bridge', pathlib.Path(__file__).parents[1] / 'scripts' / 'seleniumbase_bridge.py')
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)

camofox_spec = importlib.util.spec_from_file_location('camofox_bridge', pathlib.Path(__file__).parents[1] / 'scripts' / 'camofox_bridge.py')
camofox_bridge = importlib.util.module_from_spec(camofox_spec)
camofox_spec.loader.exec_module(camofox_bridge)


class ChallengeWorkerTests(unittest.TestCase):
    def test_worker_is_bounded_and_receives_only_endpoint_and_target(self):
        with patch.object(bridge.subprocess, 'run', return_value=SimpleNamespace(returncode=0)) as run:
            self.assertTrue(bridge.run_challenge('http://127.0.0.1:12345', 'synthetic-target'))
            args, kwargs = run.call_args
            self.assertEqual(args[0][-3:], ['--worker', 'http://127.0.0.1:12345', 'synthetic-target'])
            self.assertEqual(kwargs['timeout'], 55)
            self.assertEqual(kwargs['stdout'], subprocess.DEVNULL)
            self.assertEqual(kwargs['stderr'], subprocess.DEVNULL)

    def test_timeout_or_failure_requires_human_review(self):
        with patch.object(bridge.subprocess, 'run', side_effect=subprocess.TimeoutExpired('synthetic', 55)):
            self.assertFalse(bridge.run_challenge('http://127.0.0.1:12345', 'synthetic-target'))
        with patch.object(bridge.subprocess, 'run', return_value=SimpleNamespace(returncode=1)):
            self.assertFalse(bridge.run_challenge('http://127.0.0.1:12345', 'synthetic-target'))


class CamofoxBridgeTests(unittest.TestCase):
    def test_parse_endpoint_accepts_only_loopback_ws(self):
        self.assertEqual(
            camofox_bridge.parse_endpoint('Websocket endpoint:\x1b[93m ws://127.0.0.1:51234/abc123 \x1b[0m\n'),
            'ws://127.0.0.1:51234/abc123',
        )
        self.assertEqual(
            camofox_bridge.parse_endpoint('ws://localhost:51234/path'),
            'ws://localhost:51234/path',
        )
        self.assertIsNone(camofox_bridge.parse_endpoint('ws://192.0.2.10:51234/remote'))
        self.assertIsNone(camofox_bridge.parse_endpoint('http://127.0.0.1:51234/not-ws'))
        self.assertIsNone(camofox_bridge.parse_endpoint('ws://127.0.0.1/no-port'))
        self.assertIsNone(camofox_bridge.parse_endpoint('Launching server...'))

    def test_shutdown_process_closes_stdin_and_escalates_on_timeout(self):
        events = []

        class FakeStdin:
            closed = False

            def close(self):
                self.closed = True
                events.append('stdin_close')

        class FakeProc:
            stdin = FakeStdin()

            def poll(self):
                return None

            def wait(self, timeout=None):
                events.append(('wait', timeout))
                if len([e for e in events if isinstance(e, tuple)]) <= 2:
                    raise subprocess.TimeoutExpired('camofox', timeout)
                return 0

            def terminate(self):
                events.append('terminate')

            def kill(self):
                events.append('kill')

        camofox_bridge.shutdown_process(FakeProc())
        self.assertEqual(events, ['stdin_close', ('wait', 10), 'terminate', ('wait', 5), 'kill', ('wait', 5)])

    def test_build_launch_options_pins_loopback_host_and_spanish_locale(self):
        fake_opts = {'executable_path': '/fake/camoufox', 'firefox_user_prefs': {'a': 1}, 'headless': False}
        with patch('camoufox.utils.launch_options', return_value=fake_opts) as launch_opts, \
                patch('camoufox.utils.spoofs_window_dimensions', return_value=True):
            options, no_viewport = camofox_bridge.build_launch_options(headless=False)
            self.assertEqual(options['host'], '127.0.0.1')
            self.assertEqual(options['executablePath'], '/fake/camoufox')
            self.assertTrue(no_viewport)
            _, kwargs = launch_opts.call_args
            self.assertEqual(kwargs['locale'], 'es-ES')
            self.assertTrue(kwargs['humanize'])
            self.assertEqual(kwargs['firefox_user_prefs'], {'security.enterprise_roots.enabled': True})


if __name__ == '__main__':
    unittest.main()
