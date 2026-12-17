// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MODEL_DOWNLOAD_SOURCE,
  getModelDownloadSource,
  MODEL_DOWNLOAD_SOURCE_STORAGE_KEY,
  setModelDownloadSource,
  subscribeModelDownloadSource,
} from "./modelDownloadConfig";

describe("modelDownloadConfig", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("defaults to domestic modelscope source when unset", () => {
    expect(DEFAULT_MODEL_DOWNLOAD_SOURCE).toBe("modelscope");
    expect(getModelDownloadSource()).toBe("modelscope");
  });

  it("persists selection and notifies subscribers on change", () => {
    const listener = vi.fn();
    const unsub = subscribeModelDownloadSource(listener);
    try {
      setModelDownloadSource("huggingface");
      expect(localStorage.getItem(MODEL_DOWNLOAD_SOURCE_STORAGE_KEY)).toBe("huggingface");
      expect(getModelDownloadSource()).toBe("huggingface");
      expect(listener).toHaveBeenCalledWith("huggingface");

      setModelDownloadSource("modelscope");
      expect(getModelDownloadSource()).toBe("modelscope");
      expect(listener).toHaveBeenCalledWith("modelscope");
    } finally {
      unsub();
    }
  });
});
