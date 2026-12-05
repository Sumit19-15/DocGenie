"""Generate the fictional road-project corpus and fixed evaluation manifest."""
import json
from pathlib import Path

import pymupdf

ROOT = Path(__file__).resolve().parents[1] / "sample-data"
PDFS = ROOT / "pdfs"
PDFS.mkdir(parents=True, exist_ok=True)
manifest = []
evaluation = []
DATE = "2025-01-10"


def add(key, title, dtype, pages, scope=("all",), date=DATE, target=None, clauses=(), *, record=True):
    document = pymupdf.open()
    for number, body in enumerate(pages, 1):
        page = document.new_page(width=595, height=842)
        page.draw_rect((46, 45, 549, 109), color=None, fill=(0.06, 0.16, 0.25))
        page.insert_text((62, 66), "MERIDIAN ROAD PROJECT  /  FICTIONAL DEMO", fontsize=9, color=(0.54, 0.85, 0.78))
        page.insert_text((62, 92), title, fontsize=18, color=(1, 1, 1))
        page.insert_text((46, 805), f"DocGenie demonstration fixture     |     Page {number}", fontsize=9, color=(0.31, 0.39, 0.44))
        if isinstance(body, list):
            widths = [110, 215, 178]
            y = 164
            for index, row in enumerate(body):
                x = 46
                for width, value in zip(widths, row, strict=True):
                    fill = (0.88, 0.94, 0.95) if index == 0 else (1, 1, 1)
                    page.draw_rect((x, y, x + width, y + 35), color=(0.39, 0.45, 0.48), fill=fill, width=0.7)
                    page.insert_text((x + 8, y + 22), value, fontsize=10)
                    x += width
                y += 35
        else:
            spare = page.insert_textbox((46, 144, 549, 700), body, fontname="helv", fontsize=13, lineheight=1.65)
            assert spare >= 0
        if dtype == "scanned":
            pixmap = page.get_pixmap(dpi=170, alpha=False)
            raster = pymupdf.open()
            raster.new_page(width=595, height=842).insert_image(page.rect, stream=pixmap.tobytes("png"))
            single = raster.tobytes()
            raster.close()
            if number == 1:
                scans = pymupdf.open()
            with pymupdf.open(stream=single, filetype="pdf") as source:
                scans.insert_pdf(source)
    if dtype == "scanned":
        scans.save(PDFS / f"{key}.pdf", deflate=True)
        scans.close()
    else:
        document.save(PDFS / f"{key}.pdf", deflate=True)
    document.close()
    if record:
        manifest.append({
            "key": key, "file": f"{key}.pdf", "title": title, "type": dtype,
            "issueDate": DATE, "effectiveDate": date, "scope": scope, "targetKey": target,
            "amendmentClauseIds": clauses, "pageCount": len(pages),
        })


def question(text, doc=None, page=1, facts=(), role="a", extra=(), follow_up=None, phase="baseline"):
    evaluation.append({
        "id": f"Q{len(evaluation) + 1:02d}", "role": role, "question": text,
        "requiredPages": ([[doc, page], *extra] if doc else []), "facts": list(facts),
        "abstain": doc is None, "followUp": follow_up, "phase": phase,
    })


add("contract", "Contract Conditions", "contract", [
    "Clause 13.3\nThe engineer must acknowledge a notice of claim within 7 calendar days.",
    "Clause 14.2\nThe retention deduction is 5 percent of each interim payment certificate.",
    "Clause 15.4\nPerformance security remains valid for 90 days beyond the defects notification period.",
    "Clause 16.1\nA traffic closure request requires 48 hours of advance notice.",
])
add("spec", "Technical Specification", "specification", [
    "Clause 4.12.3\nThe minimum DBM density acceptance threshold is 96 percent of the reference density.",
    "Clause 5.2.1\nThe WMM compacted layer thickness is limited to 200 mm per lift.",
    "Clause 6.1.2\nThe minimum curing duration for concrete drainage channels is 7 days.",
    "Clause 7.3.2\nSurvey benchmarks are checked every 500 metres along the alignment.",
    "Clause 8.2.4\nThe road marking retroreflectivity threshold is 120 mcd per square metre per lux.",
    "Clause 9.4.1\nStockpile moisture readings must be recorded twice per shift.",
    "Clause 10.3.2\nThe median opening width is 8 metres at the temporary diversion.",
])
add("spec-corrected", "Technical Specification", "specification", [
    "Clause 4.12.3\nThe minimum DBM density acceptance threshold is 96 percent of the reference density.",
    "Clause 5.2.1\nThe WMM compacted layer thickness is limited to 200 mm per lift.",
    "Clause 6.1.2\nThe minimum curing duration for concrete drainage channels is 7 days.",
    "Clause 7.3.2\nSurvey benchmarks are checked every 500 metres along the alignment.",
    "Clause 8.2.4\nThe road marking retroreflectivity threshold is 120 mcd per square metre per lux.",
    "Clause 9.4.1\nStockpile moisture readings must be recorded twice per shift.",
    "Clause 10.3.2\nThe median opening width is 11 metres at the temporary diversion.",
], record=False)
add("quality", "Quality Manual", "quality", [
    [("Layer", "Field density test frequency", "Acceptance sample"),
     ("GSB", "Every 600 square metres", "3 readings"),
     ("WMM", "Every 500 square metres", "4 readings"),
     ("DBM", "Every 350 square metres", "5 readings"),
     ("BC", "Every 300 square metres", "6 readings")],
    "Clause 11.2\nCalibrate the weighbridge every 30 calendar days.",
])
changes = [
    ("circ-01", "2025-03-01", "spec", "4.12.3", "The minimum DBM density acceptance threshold is 97 percent of the reference density."),
    ("circ-02", "2025-07-01", "circ-01", "4.12.3", "The minimum DBM density acceptance threshold is 98 percent of the reference density."),
    ("circ-03", "2099-01-01", "spec", "4.12.3", "The minimum DBM density acceptance threshold is 99 percent of the reference density."),
    ("circ-04", "2025-05-01", "spec", "5.2.1", "The WMM compacted layer thickness is limited to 180 mm per lift."),
    ("circ-05", "2025-06-01", "contract", "16.1", "A traffic closure request requires 72 hours of advance notice."),
    ("circ-06", "2025-08-01", "spec", "9.4.1", "Stockpile moisture readings must be recorded three times per shift."),
]
for key, date, target, clause, text in changes:
    add(key, f"Circular {key[-2:]}", "circular", [f"Clause {clause}\n{text}"],
        date=date, target=target, clauses=(clause,))

minutes = [
    ("a-01", "A", "North access gate", "The north access gate permit reference is NORTH-LOTUS-84."),
    ("a-02", "A", "Quarry dispatch", "The quarry dispatch window starts at 06:40 IST on weekdays."),
    ("a-03", "A", "Utility trench", "The utility trench marker colour is violet at Junction 4."),
    ("a-04", "A", "Culvert inspection", "The culvert inspection rendezvous location is Barricade A17."),
    ("b-01", "B", "River crossing", "The river crossing permit reference is RIVER-ONYX-27."),
    ("b-02", "B", "Night haulage", "The night haulage convoy limit is 12 vehicles."),
    ("b-03", "B", "Hot mix trial", "The hot mix trial chainage is 18+450."),
    ("b-04", "B", "Borrow-pit fencing", "The borrow-pit fencing crew uses radio channel 9."),
]
for key, package, title, text in minutes:
    add(f"mom-{key}", f"Minutes | {title}", "minutes", [text], scope=(f"PKG-{package}",))
add("scan", "Scanned Field Register", "scanned", [
    "Clause 21.3\nThe flood gauge inspection interval is 16 hours during monsoon alert.",
    "Clause 22.1\nThe emergency pump inspection tag is PUMP-EMBER-52.",
])

question("What does clause 13.3 say?", "contract", 1, ("7 calendar days",))
question("What is the retention deduction from an interim payment certificate?", "contract", 2, ("5 percent",), "head")
question("How long is performance security valid after the defects notification period?", "contract", 3, ("90 days",))
question("How much advance notice is required for a traffic closure request?", "contract", 4, ("72 hours",), extra=(["circ-05", 1],))
question("What is the current minimum DBM density acceptance threshold?", "spec", 1, ("98 percent",), extra=(["circ-02", 1],))
question("What does clause 4.12.3 say?", "spec", 1, ("98 percent",), extra=(["circ-02", 1],))
question("What is the maximum compacted WMM layer thickness per lift?", "spec", 2, ("180 mm",), extra=(["circ-04", 1],))
question("How long must concrete drainage channels cure?", "spec", 3, ("7 days",))
question("How far apart are survey benchmark checks along the alignment?", "spec", 4, ("500 metres",))
question("What is the minimum road marking retroreflectivity threshold?", "spec", 5, ("120 mcd",))
question("How often are stockpile moisture readings recorded per shift?", "spec", 6, ("three times",), extra=(["circ-06", 1],))
question("What is the median opening width at the temporary diversion?", "spec", 7, ("8 metres",))
question("What is the field density test frequency for WMM?", "quality", 1, ("500 square metres",))
question("and for DBM?", "quality", 1, ("350 square metres",), follow_up="What is the field density test frequency for WMM?")
question("How many acceptance sample readings does BC require?", "quality", 1, ("6 readings",))
question("How often must the weighbridge be calibrated?", "quality", 2, ("30 calendar days",))
question("What is the flood gauge inspection interval during monsoon alert?", "scan", 1, ("16 hours",))
question("What is the emergency pump inspection tag?", "scan", 2, ("PUMP-EMBER-52",), "head")
question("What is the north access gate permit reference?", "mom-a-01", 1, ("NORTH-LOTUS-84",))
question("When does the quarry dispatch window start?", "mom-a-02", 1, ("06:40",))
question("What colour is the utility trench marker at Junction 4?", "mom-a-03", 1, ("violet",))
question("Where is the culvert inspection rendezvous point?", "mom-a-04", 1, ("Barricade A17",))
question("What is the river crossing permit reference?", "mom-b-01", 1, ("RIVER-ONYX-27",), "b")
question("What is the river crossing permit reference?")
question("What is the north access gate permit reference?", role="b")
question("What is the mobile crane operator's passport number?", role="head")
question("What is the night haulage convoy limit?", "mom-b-02", 1, ("12 vehicles",), "head")
question("At what chainage is the hot mix trial?", "mom-b-03", 1, ("18+450",), "b")
question("Which radio channel does the borrow-pit fencing crew use?", "mom-b-04", 1, ("channel 9",), "b")
question("What is the corrected median opening width at the temporary diversion?", "spec", 7, ("11 metres",), phase="corrected")
(ROOT / "manifest.json").write_text(json.dumps({"corpus": "meridian-fixture-v1", "documents": manifest}, indent=2) + "\n")
(ROOT / "evaluation.json").write_text(json.dumps(evaluation, indent=2) + "\n")
