"""Persist an actor-scoped idempotency key for atomic matter creation."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "feb0_matter_creation_key"
down_revision = "feaef5a6b7c8"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("case", sa.Column("creation_key", postgresql.UUID(as_uuid=True), nullable=True))
    op.add_column("case", sa.Column("creation_fingerprint", sa.String(64), nullable=True))
    op.create_unique_constraint("uq_case_creation_key", "case", ["created_by", "creation_key"])


def downgrade():
    op.drop_constraint("uq_case_creation_key", "case", type_="unique")
    op.drop_column("case", "creation_fingerprint")
    op.drop_column("case", "creation_key")
