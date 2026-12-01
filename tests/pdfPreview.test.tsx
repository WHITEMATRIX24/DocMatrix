import React from "react";
import { it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    destroy: vi.fn().mockResolvedValue(undefined),
    promise: Promise.resolve({
      numPages: 2,
      getPage: vi.fn(async (page: number) => {
        if (page === 2) throw new Error("Invalid page content");
        return {
          getViewport: ({ scale }: { scale: number }) => ({
            width: 500 * scale,
            height: 700 * scale,
          }),
          render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
        };
      }),
    }),
  }),
}));
import PdfPreview from "../src/components/documents/PdfPreview";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("clears the previous page if the next page fails to render and allows returning", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  render(<PdfPreview url="blob:synthetic" />);
  await screen.findByRole("img", { name: "PDF page 1 of 2" });
  fireEvent.click(screen.getByRole("button", { name: "Next page" }));
  await screen.findByRole("alert");
  expect(screen.getByText("Page 2 of 2")).toBeVisible();
  expect(screen.queryByRole("img", { name: "PDF page 1 of 2" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
  await screen.findByRole("img", { name: "PDF page 1 of 2" });
  expect(screen.queryByRole("alert")).toBeNull();
});
