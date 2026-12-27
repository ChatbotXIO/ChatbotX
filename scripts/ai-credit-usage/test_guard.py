"""Small regression checks for the resource guard; uses at most 64 MiB."""
import pathlib
import subprocess
import sys
import unittest

GUARD = pathlib.Path(__file__).with_name('guard.py')


class GuardTest(unittest.TestCase):
    def run_guard(self, program, rss=128, timeout=5):
        return subprocess.run(
            [sys.executable, str(GUARD), '--rss-mb', str(rss),
             '--reserve-mb', '4096', '--timeout', str(timeout), '--',
             sys.executable, '-c', program],
            capture_output=True, text=True, timeout=20,
        )

    def test_success_and_failure_propagate(self):
        self.assertEqual(self.run_guard('pass').returncode, 0)
        self.assertEqual(self.run_guard('raise SystemExit(2)').returncode, 2)

    def test_memory_limit_is_failure_even_if_child_handles_term(self):
        result = self.run_guard(
            'import signal,time; signal.signal(signal.SIGTERM, lambda *_: exit(0)); '
            'memory=bytearray(64*1024*1024); time.sleep(10)', rss=32,
        )
        self.assertEqual(result.returncode, 124, result.stdout + result.stderr)
        self.assertIn('process tree exceeded', result.stdout)

    def test_timeout_is_failure(self):
        result = self.run_guard('import time; time.sleep(10)', timeout=1)
        self.assertEqual(result.returncode, 124, result.stdout + result.stderr)
        self.assertIn('reason=timeout', result.stdout)

    def test_detached_descendant_is_counted_and_stopped(self):
        result = self.run_guard(
            'import subprocess,sys,time; '
            'p=subprocess.Popen([sys.executable,"-c",'
            '"import time; memory=bytearray(64*1024*1024); time.sleep(30)"],'
            'start_new_session=True); print(p.pid,flush=True); time.sleep(30)',
            rss=48,
        )
        self.assertEqual(result.returncode, 124, result.stdout + result.stderr)
        self.assertIn('process tree exceeded', result.stdout)
        pid = int(result.stdout.splitlines()[0])
        stat = pathlib.Path(f'/proc/{pid}/stat')
        if stat.exists():
            self.assertEqual(stat.read_text().rsplit(')', 1)[1].split()[0], 'Z')


if __name__ == '__main__':
    unittest.main()
