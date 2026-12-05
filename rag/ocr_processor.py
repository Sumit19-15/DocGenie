import os
import subprocess
import tempfile
from pathlib import Path


def recognize(page):
    """Read Tesseract word boxes and map raster pixels to PDF coordinates."""
    pixmap = page.get_pixmap(dpi=250, alpha=False)
    with tempfile.TemporaryDirectory() as directory:
        image = Path(directory) / "page.png"
        pixmap.save(image)
        process = subprocess.run(
            ["tesseract", str(image), "stdout", "-l", os.getenv("OCR_LANGUAGE", "eng"), "tsv"],
            capture_output=True, text=True, check=True, timeout=60,
        )
    import csv
    import io
    import pymupdf

    sx = page.rect.width / pixmap.width
    sy = page.rect.height / pixmap.height
    lines = {}
    for row in csv.DictReader(io.StringIO(process.stdout), delimiter="\t", quoting=csv.QUOTE_NONE):
        text = (row.get("text") or "").strip()
        if row["level"] != "5" or not text:
            continue
        x, y, width, height = (int(row[key]) for key in ("left", "top", "width", "height"))
        key = tuple(row[name] for name in ("block_num", "par_num", "line_num"))
        words, box = lines.setdefault(key, ([], pymupdf.Rect()))
        words.append(text)
        box.include_rect(pymupdf.Rect(x * sx, y * sy, (x + width) * sx, (y + height) * sy))
    return [
        (" ".join(words), list(box * page.derotation_matrix), "ocr")
        for words, box in lines.values()
    ]
