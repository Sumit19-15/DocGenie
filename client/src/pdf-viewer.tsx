import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, FileText, Minus, Plus, RotateCw, X } from 'lucide-react';
import { Document, Page, pdfjs } from 'react-pdf';
import { api, errorText, type Passage, type Source } from './api';
import 'react-pdf/dist/Page/AnnotationLayer.css';
import 'react-pdf/dist/Page/TextLayer.css';

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

export type PdfTarget = { documentId: string; versionId: string; title: string; source?: Source };

function boxPosition(box: number[], width: number, height: number, rotation: number) {
  const [x0, y0, x1, y1] = box;
  const x = x0 / width, y = y0 / height, w = (x1 - x0) / width, h = (y1 - y0) / height;
  const [left, top, boxWidth, boxHeight] = rotation === 90 ? [1 - y - h, x, h, w]
    : rotation === 180 ? [1 - x - w, 1 - y - h, w, h]
    : rotation === 270 ? [y, 1 - x - w, h, w] : [x, y, w, h];
  return { left: `${left * 100}%`, top: `${top * 100}%`, width: `${boxWidth * 100}%`, height: `${boxHeight * 100}%` };
}

export default function PdfViewer({ target, close }: { target: PdfTarget; close: () => void }) {
  const [page, setPage] = useState(target.source?.page || 1);
  const [pages, setPages] = useState(0);
  const [passage, setPassage] = useState<Passage>();
  const [message, setMessage] = useState('');
  const [rotate, setRotate] = useState(0);
  const [intrinsic, setIntrinsic] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(420);
  const scrollArea = useRef<HTMLDivElement>(null);
  const file = useMemo(() => ({ url: `/api/documents/${target.documentId}/file?v=${target.versionId}` }),
    [target.documentId, target.versionId]);
  const rotation = (intrinsic + rotate) % 360;
  useEffect(() => {
    if (!scrollArea.current) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(250, entry.contentRect.width - 30)));
    observer.observe(scrollArea.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!target.source) return;
    const controller = new AbortController();
    api<Passage>(`/api/documents/${target.documentId}/citations/${target.source.chunkId}?v=${target.versionId}`,
      { signal: controller.signal }).then(setPassage).catch((error) => {
      if (!controller.signal.aborted) setMessage(errorText(error));
    });
    return () => controller.abort();
  }, [target]);
  const activePassage = passage?.page === page ? passage : undefined;
  return <aside className="pdf-panel" aria-label="PDF source viewer">
    <div className="pdf-title"><FileText size={19} /><div><small>Source document</small><strong>{target.title}</strong></div>
      <button className="icon-button" title="Close PDF" aria-label="Close PDF" onClick={close}><X size={18} /></button></div>
    <div className="pdf-tools">
      <button className="icon-button" aria-label="Previous page" disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={17} /></button>
      <span>Page {page}{pages > 0 && ` of ${pages}`}</span>
      <button className="icon-button" aria-label="Next page" disabled={page >= pages} onClick={() => setPage(page + 1)}><ChevronRight size={17} /></button>
      <div className="spacer" />
      <button className="icon-button" aria-label="Zoom out" disabled={zoom <= .75} onClick={() => setZoom(zoom - .25)}><Minus size={17} /></button>
      <span>{zoom * 100}%</span>
      <button className="icon-button" aria-label="Zoom in" disabled={zoom >= 2} onClick={() => setZoom(zoom + .25)}><Plus size={17} /></button>
      <button className="icon-button" aria-label="Rotate page" onClick={() => setRotate((rotate + 90) % 360)}><RotateCw size={16} /></button>
    </div>
    {message && <p className="notice danger">{message}</p>}
    <div className="pdf-scroll" ref={scrollArea}>
      <Document file={file} loading={<p className="muted">Opening PDF…</p>}
        onLoadSuccess={({ numPages }) => setPages(numPages)}
        error={<p className="notice danger">The PDF is unavailable. Reopen the document to load its current version.</p>}>
        <div className="pdf-paper" data-page={page}>
          <Page pageNumber={page} width={width * zoom} rotate={rotation}
            onLoadSuccess={(loaded) => setIntrinsic(loaded.rotate)}
            renderAnnotationLayer={false} />
          {activePassage && <div className="highlights" aria-label="Highlighted cited passage">
            {activePassage.boundingBoxes.map((box, index) =>
              <span key={index} style={boxPosition(box, activePassage.pageWidth, activePassage.pageHeight, rotation)} />)}
          </div>}
        </div>
      </Document>
    </div>
    {activePassage && <div className="passage"><strong>Cited passage · page {page}</strong><p>{activePassage.text}</p></div>}
  </aside>;
}
