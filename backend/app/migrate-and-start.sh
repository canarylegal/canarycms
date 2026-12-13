#!/bin/sh
set -eu

# Preserve legacy firm state before Core drops the old public table.
python -m app.firm_module_migrate
alembic upgrade head
# Commercial revisions can extend historical tables created by Core.
python -m app.commercial_module_migrate

# Start the requested server only after every migration has succeeded.
exec "$@"
