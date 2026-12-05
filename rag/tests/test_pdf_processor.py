from pathlib import Path

import pymupdf

from chunker import chunks_for_page
from pdf_processor import PDFProcessor

PDFS = Path(__file__).resolve().parents[2] / "sample-data" / "pdfs"


def test_text_chunks_stay_with_their_clause_and_page():
    count, passages = PDFProcessor().process_pdf(PDFS / "contract.pdf")
    assert count == 4
    matches = [point for point in passages if "13.3" in point["clauseIds"]]
    assert [point["page"] for point in matches] == [1]
    assert "7 calendar days" in matches[0]["text"]
    assert matches[0]["boundingBoxes"]


def test_overlap_is_bounded_and_retains_clause():
    lines = [("Clause 4.12.3", [0, 0, 1, 1], "text")] + [
        ("Term " + str(index) + " " + "x" * 51, [0, 0, 1, 1], "text") for index in range(12)
    ]
    chunks, clause = chunks_for_page(lines, [], size=200, overlap=80)
    assert len(chunks) > 1 and clause == "4.12.3"
    assert all(chunk["clauseIds"] == ["4.12.3"] and len(chunk["text"]) <= 200 for chunk in chunks)
    assert chunks[0]["text"].splitlines()[-1] in chunks[1]["text"]


def test_table_keeps_header_and_every_row_without_text_duplication():
    _, chunks = PDFProcessor().process_pdf(PDFS / "quality.pdf")
    tables = [item for item in chunks if item["kind"] == "table"]
    assert len(tables) == 1 and tables[0]["page"] == 1
    assert "Field density test frequency" in tables[0]["text"]
    assert "DBM | Every 350 square metres | 5 readings" in tables[0]["text"]
    assert not any("Every 350" in item["text"] for item in chunks if item["kind"] != "table")


def test_image_only_pages_produce_highlightable_ocr():
    path = PDFS / "scan.pdf"
    with pymupdf.open(path) as pdf:
        assert not any(page.get_text().strip() for page in pdf)
    count, chunks = PDFProcessor().process_pdf(path)
    assert count == 2
    for page, expected in [(1, "16 hours"), (2, "PUMP-EMBER-52")]:
        found = next(item for item in chunks if item["page"] == page and expected in item["text"])
        assert found["kind"] == "ocr" and all(
            0 <= x0 < x1 <= found["pageWidth"] and 0 <= y0 < y1 <= found["pageHeight"]
            for x0, y0, x1, y1 in found["boundingBoxes"]
        )
