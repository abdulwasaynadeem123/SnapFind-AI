// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeQrFromImage } from "../src/utils/qrDetector";

describe("QR decoding timeout", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("resolves with empty QR metadata when an image never finishes loading", async () => {
    vi.useFakeTimers();

    class HangingImage {
      crossOrigin: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      naturalWidth = 0;
      naturalHeight = 0;
      width = 0;
      height = 0;
      set src(_value: string) {
        // Simulate a browser image decode that never fires load or error.
      }
    }

    vi.stubGlobal("Image", HangingImage);
    const resultPromise = decodeQrFromImage("data:image/png;base64,AAAA");
    await vi.advanceTimersByTimeAsync(15_000);

    await expect(resultPromise).resolves.toEqual({
      hasQrCode: false,
      qrCodeData: null,
      qrCodeType: "OTHER",
      qrUrl: null,
    });
  });
});
