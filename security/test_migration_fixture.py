"""Exercise the real fixture setup/cleanup without starting Docker or a database."""
import os
from pathlib import Path
import runpy
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / 'backend/tests/migration-postgres.py'


class MigrationSocketBoundaryTests(unittest.TestCase):
    def test_only_child_is_mounted_and_private_parent_is_cleaned_on_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / 'draw-offline-pg-test'
            root.mkdir(mode=0o700)
            commands = []

            def docker(args, **_kwargs):
                commands.append(args)
                if args[:2] == ['docker', 'run']:
                    mount = args[args.index('--mount') + 1]
                    self.assertEqual(mount, f'type=bind,src={root / "socket"},dst=/var/run/postgresql')
                    self.assertTrue((root / 'socket').is_dir())
                    if os.name == 'posix':
                        self.assertEqual(stat.S_IMODE(root.stat().st_mode), 0o700)
                        self.assertFalse((root / 'socket').stat().st_mode & stat.S_IWOTH)
                    self.assertEqual(args[args.index('--network') + 1], 'none')
                    self.assertIn('listen_addresses=', args)
                    raise RuntimeError('fixture Docker start failed')
                self.assertEqual(args[:3], ['docker', 'rm', '-fv'])
                return subprocess.CompletedProcess(args, 0)

            with patch('tempfile.mkdtemp', return_value=str(root)) as mkdtemp, \
                    patch('subprocess.run', side_effect=docker):
                with self.assertRaisesRegex(RuntimeError, 'fixture Docker start failed'):
                    runpy.run_path(str(SCRIPT), run_name='__main__')
            mkdtemp.assert_called_once_with(prefix='draw-offline-pg-', dir='/tmp')
            self.assertEqual(len(commands), 2)
            self.assertEqual(commands[0][commands[0].index('--name') + 1], commands[1][3])
            self.assertFalse(root.exists(), 'cleanup must remove the private parent, not just its socket child')


if __name__ == '__main__':
    unittest.main()
