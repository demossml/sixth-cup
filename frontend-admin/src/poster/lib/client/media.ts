// Фото сезонных напитков: загрузка/кадрирование через /api/admin/poster/media.
import type { ItemPhoto } from "@/lib/model";
import type { PhotoAspect, PhotoCrop, PhotoFit, SlotMm, TrimBox } from "@sixth-cup/menu-core/photoCrop";
import { posterFetch } from "./api";

const API = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_API_URL ?? "";

export type PosterAsset = {
  id: string;
  sourceUrl: string;
  previewUrl: string;
  printUrl: string;
  thumbUrl: string;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  trimBox: TrimBox;
  crop: PhotoCrop & { aspect: PhotoAspect; fit: PhotoFit; background: "#fff" };
  effectiveDpi: number;
  quality: "ok" | "upscaled" | "low";
  upscaled?: boolean;
  warnings: string[];
};

export const assetUrl = (path: string): string => (/^(https?:|data:|blob:)/i.test(path) ? path : `${API}${path}`);

const toPhoto = (a: PosterAsset): ItemPhoto => ({
  assetId: a.id,
  sourceUrl: assetUrl(a.sourceUrl || a.previewUrl),
  sourceWidth: a.sourceWidth,
  sourceHeight: a.sourceHeight,
  trimBox: a.trimBox,
  previewUrl: assetUrl(a.previewUrl),
  printUrl: assetUrl(a.printUrl),
  width: a.width,
  height: a.height,
  crop: a.crop,
  effectiveDpi: a.effectiveDpi,
  quality: a.quality,
  upscaled: a.upscaled,
  warnings: a.warnings,
});

const fail = async (res: Response) => {
  const body = (await res.clone().json().catch(() => ({}))) as { error?: string; message?: string };
  throw new Error(body.message || body.error || `HTTP ${res.status}`);
};

export async function uploadPosterMedia(file: File): Promise<{ photo: ItemPhoto; warnings: string[] }> {
  const fd = new FormData();
  fd.append("file", file);
  const res = await posterFetch("/media", { method: "POST", body: fd });
  if (!res.ok) await fail(res);
  const body = (await res.json()) as { asset: PosterAsset };
  return { photo: toPhoto(body.asset), warnings: body.asset.warnings ?? [] };
}

export async function cropPosterMedia(
  id: string,
  crop: ItemPhoto["crop"],
  slot?: SlotMm,
  autoUpscale = true,
): Promise<{ photo: ItemPhoto; warnings: string[] }> {
  const res = await posterFetch(`/media/${encodeURIComponent(id)}/crop`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ crop, slot, autoUpscale }),
  });
  if (!res.ok) await fail(res);
  const body = (await res.json()) as { asset: PosterAsset };
  return { photo: toPhoto(body.asset), warnings: body.asset.warnings ?? [] };
}
