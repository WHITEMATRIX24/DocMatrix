import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PatientDocumentsPanel } from "../src/components/documents/PatientDocumentsPanel";
import { apiClient } from "../src/services/apiClient";

let mockRole = "ORGANIZATION_ADMIN";

vi.mock("../src/services/apiClient", () => ({
  apiClient: {
    get: vi.fn(),
    upload: vi.fn(),
    getBlob: vi.fn(),
    delete: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
  },
}));

vi.mock("../src/services/permissions", () => ({
  getPermissionUser: () => ({ role: mockRole, clinicId: "c-1" }),
  canClinic: (_u: unknown, op: string) =>
    op === "document.delete"
      ? ["ORGANIZATION_ADMIN", "BRANCH_ADMIN"].includes(mockRole)
      : true,
}));

const activeDoc = {
  id: "doc-1",
  title: "Bitewing X-Ray",
  category: "Dental X-rays",
  fileName: "xray.pdf",
  fileSize: "120 KB",
  mimeType: "application/pdf",
  createdAt: "2026-12-07T08:00:00.000Z",
  toothNumbers: [],
  legalHold: false,
  legalHoldReason: null,
};

function mount() {
  return render(
    <MemoryRouter>
      <PatientDocumentsPanel patientId="pat-1" />
    </MemoryRouter>,
  );
}

describe("Document-level Legal Hold UI", () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    mockRole = "ORGANIZATION_ADMIN";
  });

  it("requires a reason to enable legal hold, displays the badge, and blocks archiving until released", async () => {
    let held = false;
    vi.mocked(apiClient.get).mockImplementation(async (path: string) => {
      if (path.endsWith("document-appointments")) return [];
      return [
        {
          ...activeDoc,
          legalHold: held,
          legalHoldReason: held ? "Pending audit" : null,
        },
      ];
    });
    vi.mocked(apiClient.patch).mockImplementation(async (_url, body: any) => {
      held = Boolean(body?.legalHold);
      return {
        ...activeDoc,
        legalHold: held,
        legalHoldReason: held ? body?.reason : null,
      };
    });

    const promptSpy = vi.spyOn(window, "prompt");
    const confirmSpy = vi.spyOn(window, "confirm");

    mount();
    await screen.findByText("Bitewing X-Ray");

    // Empty reason is rejected client-side without calling API
    promptSpy.mockReturnValueOnce("   ");
    fireEvent.click(screen.getByRole("button", { name: /Enable Legal Hold/i }));
    await screen.findByText(/reason is required/i);
    expect(apiClient.patch).not.toHaveBeenCalled();

    // Valid reason enables Legal Hold
    promptSpy.mockReturnValueOnce("Pending audit");
    fireEvent.click(screen.getByRole("button", { name: /Enable Legal Hold/i }));
    await waitFor(() => {
      expect(apiClient.patch).toHaveBeenCalledWith(
        "/patients/pat-1/documents/doc-1/legal-hold",
        { legalHold: true, reason: "Pending audit" },
      );
    });
    await screen.findByText("Legal Hold");
    await screen.findByText(/Legal Hold: Pending audit/i);

    // Archive is blocked with clear explanation while Legal Hold is active
    const archiveBtn = screen.getByRole("button", { name: /^Archive$/i });
    expect(archiveBtn).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(archiveBtn);
    await screen.findByText(/Cannot archive document while Legal Hold is active/i);
    expect(apiClient.delete).not.toHaveBeenCalled();

    // Releasing requires confirmation and allows archiving afterwards
    confirmSpy.mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: /Release Legal Hold/i }));
    expect(apiClient.patch).toHaveBeenCalledTimes(1);

    confirmSpy.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole("button", { name: /Release Legal Hold/i }));
    await waitFor(() => {
      expect(apiClient.patch).toHaveBeenLastCalledWith(
        "/patients/pat-1/documents/doc-1/legal-hold",
        { legalHold: false },
      );
    });
    await waitFor(() => {
      expect(screen.queryByText("Legal Hold")).not.toBeInTheDocument();
    });
  });

  it("hides Legal Hold and Archive actions for non-admin roles", async () => {
    mockRole = "RECEPTIONIST";
    vi.mocked(apiClient.get).mockImplementation(async (path: string) =>
      path.endsWith("document-appointments")
        ? []
        : [{ ...activeDoc, legalHold: true, legalHoldReason: "Court order" }],
    );

    mount();
    await screen.findByText("Bitewing X-Ray");
    expect(screen.getByText("Legal Hold")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Legal Hold/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Archive$/i }),
    ).not.toBeInTheDocument();
  });
});
