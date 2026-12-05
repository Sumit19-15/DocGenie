"""Page-local chunks with clause IDs and word coordinates."""
import re

CLAUSE = re.compile(r"^(?:(?:Amendment\s+to\s+)?Clause\s+)?(\d+(?:\.\d+){1,5})(?=\s|[.:)]|$)", re.I)


def chunks_for_page(lines, tables, clause=None, size=900, overlap=140, page_height=None):
    chunks = list(tables)
    group = []
    if page_height and any(CLAUSE.match(line) and box[1] < page_height * 0.22 for line, box, _ in lines):
        clause = None

    def flush():
        if not group:
            return
        start = 0
        while start < len(group):
            end, length = start, 0
            while end < len(group) and (end == start or length + len(group[end][0]) <= size):
                length += len(group[end][0]) + 1
                end += 1
            selected = group[start:end]
            chunks.append({
                "text": "\n".join(line for line, _, _ in selected),
                "boundingBoxes": [box for _, box, _ in selected],
                "clauseIds": [clause] if clause else [],
                "kind": selected[0][2],
            })
            if end == len(group):
                break
            rewind, kept = end, 0
            while rewind > start + 1 and kept + len(group[rewind - 1][0]) <= overlap:
                rewind -= 1
                kept += len(group[rewind][0]) + 1
            start = rewind
        group.clear()

    for line, box, kind in lines:
        match = CLAUSE.match(line)
        if match:
            flush()
            clause = match[1]
        group.append((line, box, kind))
    flush()
    return chunks, clause
