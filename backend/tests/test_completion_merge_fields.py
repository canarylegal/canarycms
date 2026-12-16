import io
from datetime import date
from pathlib import Path
from types import SimpleNamespace

import pytest
from docx import Document

from app.docx_util import completion_line_merge_fields, merge_precedent_codes
from app.docx_util.completion import write_completion_statement_docx


def test_completion_line_merge_fields_formats_rows_and_balance() -> None:
    class Item:
        def __init__(
            self,
            name: str,
            direction: str,
            amount_pence: int | None,
            vat_pence: int | None = None,
        ):
            self.name = name
            self.direction = direction
            self.amount_pence = amount_pence
            self.vat_pence = vat_pence

    class Category:
        def __init__(self, name: str, items: list[Item]):
            self.name = name
            self.items = items

    class Finance:
        def __init__(self) -> None:
            self.categories = [
                Category("Purchase price", [Item("Amount due", "credit", 200_000_00)]),
                Category(
                    "Costs",
                    [Item("Legal fees", "debit", 1_500_00, 300_00)],
                ),
            ]

    fields = completion_line_merge_fields(statement_date=date(2026, 6, 14), finance=Finance())
    assert fields["[COMPLETION_DATE]"] == "14 June 2026"
    assert fields["[COMPLETION_01_DESCRIPTION]"] == "PURCHASE PRICE"
    assert fields["[COMPLETION_02_DESCRIPTION]"] == "Amount due"
    assert fields["[COMPLETION_02_CREDIT]"] == "£200,000.00"
    assert fields["[COMPLETION_03_DESCRIPTION]"] == "COSTS"
    assert fields["[COMPLETION_04_DESCRIPTION]"] == "Legal fees"
    assert fields["[COMPLETION_04_DEBIT]"] == "£1,500.00"
    assert fields["[COMPLETION_05_DESCRIPTION]"] == "VAT on Legal fees"
    assert fields["[COMPLETION_05_DEBIT]"] == "£300.00"
    assert fields["[COMPLETION_BALANCE_LABEL]"] == "BALANCE DUE TO CLIENT"
    assert fields["[COMPLETION_BALANCE_AMOUNT]"] == "£198,200.00"


@pytest.mark.parametrize("credits, expected_label, expected_amount", [
    (0, "BALANCE DUE FROM CLIENT", "£1,481.40"),
    (200_000, "BALANCE DUE TO CLIENT", "£518.60"),
    (148_140, "BALANCE", "£0.00"),
])
@pytest.mark.parametrize("template", [True, False], ids=["bundled-template", "fallback"])
def test_completion_balance_tells_client_who_owes_money(tmp_path, credits, expected_label, expected_amount, template):
    # Legal fees plus VAT are owed by the client; receipts reduce that debt.
    finance = SimpleNamespace(categories=[SimpleNamespace(name="Client account", items=[
        SimpleNamespace(name="Fees", direction="debit", amount_pence=123_450, vat_pence=24_690),
        SimpleNamespace(name="Money received", direction="credit", amount_pence=credits, vat_pence=None),
    ])])
    if template:
        fields = completion_line_merge_fields(statement_date=date(2026, 12, 16), finance=finance)
        assert fields["[COMPLETION_TOTAL_DEBIT]"] == "£1,481.40"
        assert fields["[COMPLETION_BALANCE_LABEL]"] == expected_label
        assert fields["[COMPLETION_BALANCE_AMOUNT]"] == expected_amount
        seed = Path(__file__).parents[1] / "precedents_seed/bundle/g2_completion_statement.docx"
        doc = Document(io.BytesIO(merge_precedent_codes(seed.read_bytes(), fields)))
    else:
        output = tmp_path / "completion.docx"
        write_completion_statement_docx(output, case_number="900001", client_name="QA Client", finance=finance)
        doc = Document(output)
    cells = [cell.text for table in doc.tables for row in table.rows for cell in row.cells]
    assert expected_label in cells
    assert expected_amount in cells
    assert set(cells) & {"BALANCE", "BALANCE DUE FROM CLIENT", "BALANCE DUE TO CLIENT"} == {expected_label}
