"""Run the production startup script against disposable, genuinely empty databases."""
from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
import uuid

from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

BACKEND = Path(__file__).resolve().parents[1]
PACKAGE = BACKEND / "tests/fixtures/startup-commercial"
STARTED = "startup-regression-server-started"


@unittest.skipUnless(os.getenv("STARTUP_MIGRATION_TEST") == "1", "isolated migration stack only")
class StartupMigrationsPostgresTest(unittest.TestCase):
    def setUp(self):
        url = make_url(os.environ["DATABASE_URL"])
        # The dedicated Compose stack owns this harness; never target a deployment DB.
        self.assertEqual((url.host, url.database), ("db", "startup_harness"))
        self.admin = create_engine(url, isolation_level="AUTOCOMMIT")
        self.name = "startup_" + uuid.uuid4().hex
        with self.admin.connect() as connection:
            connection.exec_driver_sql(f'CREATE DATABASE "{self.name}"')
        self.url = url.set(database=self.name)
        self.engine = create_engine(self.url)
        self.addCleanup(self.remove_database)
        with self.engine.connect() as connection:
            self.assertEqual(connection.scalar(text(
                "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'"
            )), 0)

    def remove_database(self):
        self.engine.dispose()
        try:
            with self.admin.connect() as connection:
                connection.exec_driver_sql(f'DROP DATABASE "{self.name}" WITH (FORCE)')
        finally:
            self.admin.dispose()

    def startup(self, package: Path | None = None, *, success: bool = True):
        env = {
            **os.environ,
            "DATABASE_URL": self.url.render_as_string(hide_password=False),
            "FIRM_PACKAGE_DIR": "/absent-firm",
            "FIRM_MODULE_DIR": "/absent-firm/module",
            "COMMERCIAL_PACKAGE_DIR": str(package or "/absent-commercial"),
            "COMMERCIAL_MODULE_DIR": str(package / "module") if package else "/absent-commercial/module",
        }
        result = subprocess.run(
            ["sh", "app/migrate-and-start.sh", sys.executable, "-c", f"print({STARTED!r})"],
            cwd=BACKEND, env=env, capture_output=True, text=True, timeout=120,
        )
        output = result.stdout + result.stderr
        if success:
            self.assertEqual(result.returncode, 0, output)
            self.assertIn(STARTED, result.stdout)
        else:
            self.assertNotEqual(result.returncode, 0, output)
            self.assertNotIn(STARTED, result.stdout)
        return output

    def assert_core_at_head(self):
        scripts = ScriptDirectory.from_config(Config(str(BACKEND / "alembic.ini")))
        with self.engine.connect() as connection:
            revisions = set(connection.execute(text("SELECT version_num FROM alembic_version")).scalars())
        self.assertEqual(revisions, set(scripts.get_heads()))

    def test_fresh_core_without_optional_packages(self):
        self.startup()
        self.assert_core_at_head()
        self.startup()
        with self.engine.connect() as connection:
            self.assertIsNotNone(connection.scalar(text("SELECT to_regclass('public.case')")))
            self.assertIsNone(connection.scalar(text("SELECT to_regclass('startup_commercial.schema_migrations')")))

    def test_fresh_commercial_dependency_and_repeat_start_preserve_data(self):
        # Revision 002 ALTERs Core's case table and adds an FK to it. The old
        # commercial-first order fails on this empty database with UndefinedTable.
        self.startup(PACKAGE)
        self.assert_core_at_head()
        with self.engine.begin() as connection:
            self.assertEqual(connection.scalar(text("SELECT note FROM startup_commercial.receipt WHERE id=1")), "first startup")
            connection.execute(text("UPDATE startup_commercial.receipt SET note='keep me' WHERE id=1"))
        self.startup(PACKAGE)
        self.assert_core_at_head()
        with self.engine.connect() as connection:
            self.assertEqual(connection.execute(text("SELECT revision FROM startup_commercial.schema_migrations ORDER BY revision")).scalars().all(), ["001", "002"])
            self.assertEqual(connection.scalar(text("SELECT note FROM startup_commercial.receipt WHERE id=1")), "keep me")
            self.assertEqual(connection.scalar(text("SELECT count(*) FROM startup_commercial.receipt")), 1)
            self.assertEqual(connection.scalar(text("SELECT count(*) FROM information_schema.columns WHERE table_schema='public' AND table_name='case' AND column_name='startup_regression_marker'")), 1)

    def test_failed_commercial_revision_prevents_server_start(self):
        with tempfile.TemporaryDirectory() as directory:
            package = Path(directory) / "commercial"
            shutil.copytree(PACKAGE, package)
            revision = package / "module/migrations/versions/002_core_dependency.sql"
            revision.write_text("SELECT * FROM startup_commercial.deliberately_missing;\n")
            output = self.startup(package, success=False)
            self.assertIn("deliberately_missing", output)
        self.assert_core_at_head()
        with self.engine.connect() as connection:
            self.assertEqual(connection.execute(text("SELECT revision FROM startup_commercial.schema_migrations")).scalars().all(), ["001"])


if __name__ == "__main__":
    unittest.main()
