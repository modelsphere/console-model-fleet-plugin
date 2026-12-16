export type ModelDownloadSource = "modelscope" | "huggingface";

export const DEFAULT_MODEL_DOWNLOAD_SOURCE: ModelDownloadSource = "modelscope";
export const MODEL_DOWNLOAD_SOURCE_STORAGE_KEY = "modelsphere.modelDownloadSource";
export const MODEL_DOWNLOAD_SOURCE_CHANGE_EVENT = "modelsphere:model-download-source-change";

export interface ModelDownloadSourceOption {
  value: ModelDownloadSource;
  label: string;
  shortLabel: string;
  description: string;
}

export const MODEL_DOWNLOAD_SOURCE_OPTIONS: readonly ModelDownloadSourceOption[] = [
  {
    value: "modelscope",
    label: "ModelScope（魔搭社区 · 国内默认）",
    shortLabel: "ModelScope（国内）",
    description: "默认从国内魔搭社区拉取模型权重，适合国内网络环境。",
  },
  {
    value: "huggingface",
    label: "Hugging Face（国际源）",
    shortLabel: "Hugging Face",
    description: "从 Hugging Face Hub 拉取模型权重，需具备海外网络访问或镜像配置。",
  },
] as const;

export function parseModelDownloadSource(raw: unknown): ModelDownloadSource {
  if (typeof raw !== "string") return DEFAULT_MODEL_DOWNLOAD_SOURCE;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "huggingface" || normalized === "hf") return "huggingface";
  if (normalized === "modelscope" || normalized === "ms") return "modelscope";
  return DEFAULT_MODEL_DOWNLOAD_SOURCE;
}

export function getModelDownloadSource(): ModelDownloadSource {
  try {
    if (typeof localStorage === "undefined") return DEFAULT_MODEL_DOWNLOAD_SOURCE;
    return parseModelDownloadSource(localStorage.getItem(MODEL_DOWNLOAD_SOURCE_STORAGE_KEY));
  } catch {
    return DEFAULT_MODEL_DOWNLOAD_SOURCE;
  }
}

export function setModelDownloadSource(source: ModelDownloadSource): void {
  const normalized = parseModelDownloadSource(source);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(MODEL_DOWNLOAD_SOURCE_STORAGE_KEY, normalized);
    }
  } catch {
    // Ignore storage quota / privacy mode failures.
  }
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(MODEL_DOWNLOAD_SOURCE_CHANGE_EVENT, { detail: normalized }));
  }
}

export function subscribeModelDownloadSource(listener: (source: ModelDownloadSource) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onCustom = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    listener(parseModelDownloadSource(detail));
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === MODEL_DOWNLOAD_SOURCE_STORAGE_KEY) {
      listener(parseModelDownloadSource(event.newValue));
    }
  };
  window.addEventListener(MODEL_DOWNLOAD_SOURCE_CHANGE_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(MODEL_DOWNLOAD_SOURCE_CHANGE_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}

export function modelDownloadSourceLabel(source: ModelDownloadSource): string {
  return MODEL_DOWNLOAD_SOURCE_OPTIONS.find((item) => item.value === source)?.shortLabel ?? source;
}
