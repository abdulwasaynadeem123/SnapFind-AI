import { createWorker } from "tesseract.js";
import {
  preprocessImageForOcr,
  extractStructuredEntitiesFromText,
  ExtractedEntities,
  hasUrduOrArabicScript,
} from "../utils/ocrPreprocessing";

export interface OCRResult {
  success: boolean;
  text: string;
  ocrText?: string;
  confidence: number;
  isLowConfidence: boolean;
  lines: string[];
  words: string[];
  provider: string;
  entities: ExtractedEntities;
  hasUrduOrArabic?: boolean;
}

async function toBase64String(input: string | File | Blob): Promise<string> {
  if (typeof input === "string") {
    return input;
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(input);
  });
}

export interface OCROptions {
  lang?: string;
  skipPreprocessing?: boolean;
}

/**
 * Singleton OCR Worker Manager
 * Reuses a single Tesseract worker across image scans where supported by browser sandbox,
 * and gracefully falls back to Server Vision OCR if client web workers are restricted.
 */
class OCRWorkerManager {
  private workerSlots: Array<{ instance: any | null; promise: Promise<any | null> | null; language: string }> = [];
  private isWorkerSupported: boolean = true;
  private initAttempted: boolean = false;
  private currentLanguage: string = "eng";
  private progressCallbacks: Array<((progress: number, status: string) => void) | null> = [];
  private queue: Array<(workerSlotIndex: number) => Promise<void>> = [];
  private activeWorkerSlots = new Set<number>();

  /**
   * Two independent Tesseract workers remove the old single-worker bottleneck
   * without spawning an unbounded number of memory-heavy WASM workers.
   */
  private getMaxWorkers(): number {
    if (typeof navigator !== "undefined" && navigator.hardwareConcurrency) {
      return navigator.hardwareConcurrency >= 4 ? 2 : 1;
    }
    return 1;
  }

  public isSupported(): boolean {
    return this.isWorkerSupported;
  }

  public getLanguage(): string {
    return this.currentLanguage;
  }

  /** Set the language used by subsequent jobs; workers switch lazily when idle. */
  public async setLanguage(lang: string = "eng"): Promise<void> {
    this.currentLanguage = lang.trim().toLowerCase() || "eng";
  }

  private async getWorker(
    slotIndex: number,
    targetLang: string,
    onProgress?: (progress: number, status: string) => void
  ): Promise<any | null> {
    if (!this.isWorkerSupported || typeof window === "undefined" || typeof Worker === "undefined") {
      this.isWorkerSupported = false;
      return null;
    }

    let slot = this.workerSlots[slotIndex];
    if (slot?.instance && slot.language === targetLang) return slot.instance;

    if (slot?.instance) {
      try {
        await slot.instance.terminate();
      } catch {}
      slot.instance = null;
      slot.promise = null;
    }

    if (!slot) {
      slot = { instance: null, promise: null, language: targetLang };
      this.workerSlots[slotIndex] = slot;
    }

    if (!slot.promise) {
      slot.language = targetLang;
      this.initAttempted = true;
      slot.promise = (async () => {
        try {
          const worker = await createWorker(targetLang, 1, {
            logger: (m: any) => {
              const progressCallback = this.progressCallbacks[slotIndex];
              if (!m || !progressCallback) return;
              const status = m.status || "processing";
              const progress = typeof m.progress === "number" ? m.progress : 0;
              if (status === "recognizing text") {
                progressCallback(50 + Math.round(progress * 40), `Scanning characters (${Math.round(progress * 100)}%)...`);
              } else if (status === "loading language traineddata") {
                progressCallback(25 + Math.round(progress * 15), "Loading OCR language model...");
              } else if (status === "initializing api") {
                progressCallback(45, "Initializing Tesseract engine...");
              }
            },
            errorHandler: (e) => {
              console.warn("[OCRWorkerManager] Tesseract runtime notice:", e);
            },
          });
          slot!.instance = worker;
          this.isWorkerSupported = true;
          return worker;
        } catch (err) {
          console.warn("[OCRWorkerManager] Client Tesseract worker unavailable; using server OCR fallback.", err);
          this.isWorkerSupported = false;
          slot!.instance = null;
          slot!.promise = null;
          return null;
        }
      })();
    }

    return slot.promise;
  }

  /** Pre-warm one worker so the first screenshot does not pay initialization cost. */
  public preloadWorker(): void {
    if (typeof window === "undefined" || typeof Worker === "undefined" || !this.isWorkerSupported) return;
    if (!this.initAttempted && !this.workerSlots[0]?.promise && !this.workerSlots[0]?.instance) {
      this.getWorker(0, this.currentLanguage).catch(() => {
        this.isWorkerSupported = false;
      });
    }
  }

  public async recognize(
    imageSource: string | File | Blob,
    onProgress?: (progress: number, status: string) => void,
    options?: OCROptions
  ): Promise<OCRResult> {
    const skipPreprocessing = options?.skipPreprocessing ?? false;
    const requestedLang = options?.lang || this.currentLanguage;

    return new Promise<OCRResult>((resolve) => {
      const task = async (workerSlotIndex: number) => {
        this.progressCallbacks[workerSlotIndex] = onProgress || null;
        try {
          if (onProgress) onProgress(10, "Optimizing image contrast & sharpness for OCR...");

          let processedImage = imageSource;
          if (!skipPreprocessing) {
            try {
              processedImage = await preprocessImageForOcr(imageSource);
            } catch {
              processedImage = imageSource;
            }
          }

          if (onProgress) onProgress(30, "Checking OCR Engine availability...");
          const worker = await this.getWorker(workerSlotIndex, requestedLang, onProgress);

          if (!worker) {
            if (onProgress) onProgress(50, "Scanning with Server Vision OCR...");
            try {
              const base64Payload = await toBase64String(processedImage);
              resolve(await extractTextServerOCR(base64Payload));
            } catch {
              resolve(this.createEmptyFallbackResult());
            }
            return;
          }

          if (onProgress) onProgress(60, "Scanning text on image...");
          const ret = await worker.recognize(processedImage);
          if (onProgress) onProgress(90, "Extracting structured entities & formatting...");

          const rawText = ret.data?.text || "";
          const cleanText = rawText.trim();
          const confidence = Math.round(ret.data?.confidence || 0);
          const isLowConfidence = confidence < 65 && cleanText.length > 0;
          const lines = cleanText.split("\n").filter((line: string) => line.trim().length > 0);
          const words = cleanText.split(/\s+/).filter((word: string) => word.trim().length > 0);
          const entities = extractStructuredEntitiesFromText(cleanText);

          resolve({
            success: true,
            text: cleanText,
            ocrText: cleanText,
            confidence,
            isLowConfidence,
            lines,
            words,
            provider: "Tesseract.js (Enhanced Preprocessed)",
            entities,
            hasUrduOrArabic: hasUrduOrArabicScript(cleanText),
          });
        } catch (err: any) {
          console.warn("[OCRWorkerManager] Client OCR notice; trying server fallback:", err?.message || err);
          const slot = this.workerSlots[workerSlotIndex];
          if (slot?.instance) {
            try {
              await slot.instance.terminate();
            } catch {}
            slot.instance = null;
            slot.promise = null;
          }

          try {
            const base64Payload = await toBase64String(imageSource);
            resolve(await extractTextServerOCR(base64Payload));
          } catch {
            resolve(this.createEmptyFallbackResult());
          }
        } finally {
          this.progressCallbacks[workerSlotIndex] = null;
        }
      };

      this.queue.push(task);
      this.processQueue();
    });
  }

  private createEmptyFallbackResult(): OCRResult {
    return {
      success: false,
      text: "",
      ocrText: "",
      confidence: 0,
      isLowConfidence: true,
      lines: [],
      words: [],
      provider: "OCR Standby (Vision Fallback)",
      entities: {
        dates: [],
        phoneNumbers: [],
        emails: [],
        urls: [],
        amounts: [],
        trackingNumbers: [],
      },
    };
  }

  /** Run a bounded number of independent workers; each worker consumes one task at a time. */
  private processQueue(): void {
    const maxWorkers = this.getMaxWorkers();
    while (this.activeWorkerSlots.size < maxWorkers && this.queue.length > 0) {
      let workerSlotIndex = 0;
      while (this.activeWorkerSlots.has(workerSlotIndex)) workerSlotIndex++;
      this.activeWorkerSlots.add(workerSlotIndex);
      void (async () => {
        try {
          while (this.queue.length > 0) {
            const nextTask = this.queue.shift();
            if (!nextTask) break;
            await nextTask(workerSlotIndex);
          }
        } finally {
          this.activeWorkerSlots.delete(workerSlotIndex);
          if (this.queue.length > 0) this.processQueue();
        }
      })();
    }
  }

  public async terminate(): Promise<void> {
    const slots = this.workerSlots;
    this.workerSlots = [];
    await Promise.all(slots.map(async (slot) => {
      if (slot.instance) {
        try {
          await slot.instance.terminate();
        } catch {}
      }
    }));
  }
}
export const ocrWorkerManager = new OCRWorkerManager();

/**
 * Free client-side OCR text extraction using reusable persistent Tesseract worker with server fallback
 */
export async function extractTextClientOCR(
  imageSource: string | File | Blob,
  onProgress?: (progress: number, status: string) => void,
  options?: OCROptions
): Promise<OCRResult> {
  return ocrWorkerManager.recognize(imageSource, onProgress, options);
}

/**
 * Extract OCR text via Server API (OCR.Space API with Tesseract & Vision fallback)
 * Uploads screenshot using multipart/form-data
 */
export async function extractTextServerOCR(
  input: string | File | Blob,
  fileName: string = "screenshot.png"
): Promise<OCRResult> {
  try {
    const formData = new FormData();

    if (typeof input !== "string") {
      formData.append("file", input, fileName);
    } else if (input.startsWith("data:")) {
      // Convert data URL to Blob for clean multipart/form-data transfer
      const [header, base64Data] = input.split(",");
      const mimeMatch = header.match(/:(.*?);/);
      const mimeType = mimeMatch ? mimeMatch[1] : "image/png";
      const byteCharacters = atob(base64Data);
      const byteNumbers = new Array(byteCharacters.length);
      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      const blob = new Blob([byteArray], { type: mimeType });
      formData.append("file", blob, fileName);
    } else {
      // Raw base64 string
      const byteCharacters = atob(input);
      const byteNumbers = new Array(byteCharacters.length);
      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      const blob = new Blob([byteArray], { type: "image/png" });
      formData.append("file", blob, fileName);
    }

    const response = await fetch("/api/ocr", {
      method: "POST",
      body: formData, // Browser automatically sets Content-Type: multipart/form-data with boundary
      // OCR provider/network stalls should fail back instead of hanging the importer.
      signal: AbortSignal.timeout(25_000),
    });

    if (!response.ok) {
      throw new Error(`Server returned ${response.status}`);
    }

    const data = await response.json();
    const extractedText = (data.ocrText || data.text || "").trim();
    const confidence = data.confidence || 95;
    const isLowConfidence = confidence < 65;
    const entities = extractStructuredEntitiesFromText(extractedText);

    return {
      success: true,
      text: extractedText,
      ocrText: extractedText,
      confidence,
      isLowConfidence,
      entities,
      lines: extractedText.split("\n").filter((l: string) => l.trim()),
      words: extractedText.split(/\s+/).filter((w: string) => w.trim()),
      provider: data.provider || "OCR.Space Cloud Engine",
    };
  } catch (error: any) {
    console.warn("Server OCR notice:", error?.message || error);
    // If client worker is explicitly supported, try client OCR
    if (typeof input === "string" && ocrWorkerManager.isSupported()) {
      return extractTextClientOCR(input);
    }
    return {
      success: false,
      text: "",
      ocrText: "",
      confidence: 0,
      isLowConfidence: true,
      lines: [],
      words: [],
      provider: "OCR Standby",
      entities: {
        dates: [],
        phoneNumbers: [],
        emails: [],
        urls: [],
        amounts: [],
        trackingNumbers: [],
      },
    };
  }
}
