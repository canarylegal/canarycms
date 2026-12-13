"""Check failure gates and argument forwarding without a database or Docker."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[2] / "backend/app/migrate-and-start.sh"


class MigrationStartupTest(unittest.TestCase):
    def run_startup(self, fail_at=""):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in ("python", "alembic", "server"):
                executable = root / name
                executable.write_text(
                    '#!/bin/sh\n'
                    'stage="$(basename "$0") $*"\n'
                    'printf "%s\\n" "$stage" >> "$STAGES"\n'
                    '[ "$stage" != "$FAIL_AT" ] || exit 17\n'
                    'if [ "$(basename "$0")" = server ]; then\n'
                    '  [ "$#" = 1 ] && [ "$1" = "argument with spaces" ] || exit 18\n'
                    'fi\n'
                )
                executable.chmod(0o755)
            log = root / "stages"
            result = subprocess.run(
                ["sh", str(SCRIPT), "server", "argument with spaces"],
                env={**os.environ, "PATH": f"{root}:{os.environ['PATH']}", "STAGES": str(log), "FAIL_AT": fail_at},
                capture_output=True, text=True,
            )
            return result, log.read_text().splitlines()

    def test_preserves_firm_upgrade_order_and_forwards_server_arguments(self):
        result, stages = self.run_startup()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(stages, ["python -m app.firm_module_migrate", "alembic upgrade head", "python -m app.commercial_module_migrate", "server argument with spaces"])

    def test_every_failed_stage_prevents_later_migrations_and_server_start(self):
        stages = ["python -m app.firm_module_migrate", "alembic upgrade head", "python -m app.commercial_module_migrate"]
        for index, stage in enumerate(stages):
            with self.subTest(stage=stage):
                result, actual = self.run_startup(fail_at=stage)
                self.assertEqual(result.returncode, 17)
                self.assertEqual(actual, stages[:index + 1])
