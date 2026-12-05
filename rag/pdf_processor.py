"""Extract page-local chunks with one-based PDF page numbers."""
import re
from collections import Counter

import pymupdf

from chunker import chunks_for_page
from ocr_processor import recognize


class PDFProcessor:
    def process_pdf(self, path):
        chunks = []
        clause = None
        with pymupdf.open(path) as pdf:
            if pdf.needs_pass:
                raise ValueError("Password-protected PDFs cannot be indexed.")
            if not 1 <= len(pdf) <= 1200:
                raise ValueError("A PDF must have between 1 and 1200 pages.")
            extracted = []
            repeats = Counter()
            for page in pdf:
                tables = extract_tables(page)
                lines = extract_lines(page, tables)
                if sum(len(line[0]) for line in lines) < 12 and not tables:
                    lines = recognize(page)
                bounds = page.rect * page.derotation_matrix
                extracted.append((bounds, lines, tables))
                repeats.update({signature(line, bounds.height) for line in lines} - {None})
            for page_num, (bounds, lines, tables) in enumerate(extracted, 1):
                lines = [
                    line for line in lines
                    if repeats[signature(line, bounds.height)] < 2
                    and not (line[1][1] > bounds.height * 0.92 and re.search(r"\bpage\s+\d+\s*$", line[0], re.I))
                ]
                records, clause = chunks_for_page(lines, tables, clause, page_height=bounds.height)
                chunks.extend({
                    **record, "page": page_num,
                    "pageWidth": bounds.width, "pageHeight": bounds.height,
                } for record in records)
            return len(pdf), chunks


def signature(line, height):
    text, (_, top, _, bottom), _ = line
    if top < height * 0.135 or bottom > height * 0.92:
        return re.sub(r"\bpage\s+\d+\b", "page #", " ".join(text.casefold().split()))
    return None


def extract_tables(page):
    tables = []
    for table in page.find_tables().tables:
        rows = table.extract()
        if len(rows) < 2:
            continue
        text = "\n".join(" | ".join(" ".join((cell or "").split()) for cell in row) for row in rows)
        boxes = [list(table.bbox)]
        header = table.header
        if header.external and any(header.names):
            text = " | ".join(str(name or "") for name in header.names) + "\n" + text
            boxes.append(list(header.bbox))
        tables.append({"text": text, "boundingBoxes": boxes, "clauseIds": [], "kind": "table"})
    return tables


def extract_lines(page, tables):
    table_boxes = [pymupdf.Rect(box) for table in tables for box in table["boundingBoxes"]]
    lines = {}
    for x0, y0, x1, y1, word, block, line, _ in page.get_text("words", sort=True):
        box = pymupdf.Rect(x0, y0, x1, y1)
        midpoint = (box.tl + box.br) / 2
        if any(midpoint in table_box for table_box in table_boxes):
            continue
        words, bounds = lines.setdefault((block, line), ([], pymupdf.Rect()))
        words.append(word)
        bounds.include_rect(box)
    return [(" ".join(words), list(box), "text") for words, box in lines.values()]
