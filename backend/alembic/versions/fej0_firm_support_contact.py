"""Retain contact-only Support fallback independently of the mounted firm package."""
from alembic import op
import sqlalchemy as sa

revision = 'fej0_firm_support_contact'
down_revision = 'fei0_mail_plugin_handoff'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('firm_settings', sa.Column('support_contact_cache_json', sa.Text(), nullable=True))


def downgrade():
    op.drop_column('firm_settings', 'support_contact_cache_json')
