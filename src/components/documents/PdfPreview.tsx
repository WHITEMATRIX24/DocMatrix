/// <reference types="vite/client" />
import React, { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minus,
  Plus,
} from "lucide-react";
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
} from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
GlobalWorkerOptions.workerSrc = workerUrl;

export default function PdfPreview({ url }: { url: string }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState("");
  const [rendering, setRendering] = useState(true);
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(700);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry.contentRect.width),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let active = true;
    setPdf(null);
    setPage(1);
    setError("");
    const task = getDocument({
      url,
      enableXfa: false,
      disableAutoFetch: true,
      disableStream: true,
    });
    task.promise
      .then((document) => {
        if (active) setPdf(document);
      })
      .catch(() => {
        if (active)
          setError(
            "This PDF could not be rendered. Download it to view in your document software.",
          );
      });
    return () => {
      active = false;
      void task.destroy().catch(() => {});
    };
  }, [url]);
  useEffect(() => {
    container.current?.replaceChildren();
    if (!pdf) return;
    let active = true;
    let render:
      | ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["render"]>
      | undefined;
    setRendering(true);
    setError("");
    pdf
      .getPage(page)
      .then(async (documentPage) => {
        if (!active) return;
        const base = documentPage.getViewport({ scale: 1 });
        const scale = Math.min(
          zoom * Math.min(width / base.width, 1.5),
          4096 / base.width,
          4096 / base.height,
        );
        const viewport = documentPage.getViewport({ scale });
        const canvas = window.document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        canvas.setAttribute("role", "img");
        canvas.setAttribute(
          "aria-label",
          `PDF page ${page} of ${pdf.numPages}`,
        );
        render = documentPage.render({ canvas, viewport });
        await render.promise;
        if (active) {
          container.current?.replaceChildren(canvas);
          setRendering(false);
        }
      })
      .catch(() => {
        if (active) {
          container.current?.replaceChildren();
          setError(
            "This PDF page could not be rendered. You can still download the original.",
          );
          setRendering(false);
        }
      });
    return () => {
      active = false;
      render?.cancel();
      container.current?.replaceChildren();
    };
  }, [pdf, page, zoom, width]);
  return (
    <section className="dm-doc-pdf-viewer" aria-label="PDF preview">
      {error && (
        <p className="dm-doc-viewer-status" role="alert">
          {error}
        </p>
      )}
      {!pdf && !error && (
        <p className="dm-doc-viewer-status" role="status">
          Loading PDF…
        </p>
      )}
      {pdf && (
        <>
          <div
            className="dm-doc-viewer-toolbar"
            role="toolbar"
            aria-label="PDF controls"
          >
            <div className="dm-doc-page-controls">
              <button
                aria-label="Previous page"
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
              >
                <ChevronLeft size={17} aria-hidden="true" />
              </button>
              <span>
                Page {page} of {pdf.numPages}
              </span>
              <button
                disabled={page >= pdf.numPages}
                aria-label="Next page"
                onClick={() => setPage((p) => p + 1)}
              >
                <ChevronRight size={17} aria-hidden="true" />
              </button>
            </div>
            <div className="dm-doc-zoom-controls">
              <button
                aria-label="Zoom out"
                disabled={zoom <= 0.5}
                onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}
              >
                <Minus size={16} aria-hidden="true" />
              </button>
              <output aria-live="polite">{Math.round(zoom * 100)}%</output>
              <button
                aria-label="Zoom in"
                disabled={zoom >= 3}
                onClick={() => setZoom((z) => Math.min(3, z + 0.25))}
              >
                <Plus size={16} aria-hidden="true" />
              </button>
              <button onClick={() => setZoom(1)}>
                <Maximize2 size={15} aria-hidden="true" />
                Fit
              </button>
            </div>
          </div>
          {rendering && (
            <p className="dm-doc-viewer-status" role="status">
              Rendering PDF page…
            </p>
          )}
        </>
      )}
      <div ref={container} className="dm-doc-pdf-canvas" />
    </section>
  );
}
