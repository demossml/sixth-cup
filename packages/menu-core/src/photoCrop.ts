// Общая математика кадрирования фото сезонных напитков.
// Одна и та же функция используется в браузерном редакторе и на backend (sharp),
// чтобы preview совпадал с печатным PNG/PDF.
export type PhotoAspect = "4:5" | "3:2" | "1:1";
export type PhotoFit = "contain" | "cover";

export interface TrimBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PhotoCrop {
  zoom: number;
  x: number;
  y: number;
  rotation: number;
  aspect: PhotoAspect;
  fit?: PhotoFit;
  background?: "#fff";
}

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SlotMm {
  w: number;
  h: number;
}

export const MIN_PRINT_DPI = 300;

export const aspectRatio = (a: PhotoAspect): number => (a === "4:5" ? 4 / 5 : a === "3:2" ? 3 / 2 : 1);
export const fitOf = (c: PhotoCrop): PhotoFit => (c.fit === "cover" ? "cover" : "contain");
export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Размеры слотов на листе, мм: один источник с layoutMenu. */
export const seasonalSlotMm = (style: "seasonalCards" | "seasonalHero" | "seasonalStrip"): SlotMm => {
  if (style === "seasonalHero") return { w: 62, h: 77.5 };
  if (style === "seasonalStrip") return { w: 20, h: 20 };
  return { w: 50.77, h: 63.46 };
};

export const normalizeTrim = (w: number, h: number, trim?: TrimBox | null): TrimBox => {
  if (!trim || trim.w <= 0 || trim.h <= 0) return { x: 0, y: 0, w, h };
  const x = clamp(trim.x, 0, Math.max(0, w - 1));
  const y = clamp(trim.y, 0, Math.max(0, h - 1));
  return {
    x,
    y,
    w: clamp(trim.w, 1, w - x),
    h: clamp(trim.h, 1, h - y),
  };
};

/**
 * Окно исходника, которое попадает в рамку.
 * - contain: zoom=1 - весь обрезанный предмет (белые поля допустимы); zoom>1 приближает равномерно.
 * - cover: zoom=1 - максимальный aspect-бокс внутри предмета (края могут обрезаться).
 */
export const cropWindow = (sourceW: number, sourceH: number, trim: TrimBox | null | undefined, crop: PhotoCrop): CropRect => {
  const t = normalizeTrim(sourceW, sourceH, trim);
  const zoom = clamp(Number(crop.zoom) || 1, 1, 4);
  const aspect = aspectRatio(crop.aspect);
  let w: number;
  let h: number;
  if (fitOf(crop) === "cover") {
    w = Math.min(t.w, t.h * aspect) / zoom;
    h = w / aspect;
    if (h > t.h) {
      h = t.h / zoom;
      w = h * aspect;
    }
  } else {
    w = t.w / zoom;
    h = t.h / zoom;
  }
  const nx = Number.isFinite(Number(crop.x)) ? clamp(Number(crop.x), 0, 1) : 0.5;
  const ny = Number.isFinite(Number(crop.y)) ? clamp(Number(crop.y), 0, 1) : 0.5;
  const cx = clamp(t.x + nx * t.w, t.x + w / 2, t.x + t.w - w / 2);
  const cy = clamp(t.y + ny * t.h, t.y + h / 2, t.y + t.h - h / 2);
  return {
    x: clamp(cx - w / 2, 0, Math.max(0, sourceW - w)),
    y: clamp(cy - h / 2, 0, Math.max(0, sourceH - h)),
    w: Math.max(1, w),
    h: Math.max(1, h),
  };
};

/** Эффективное разрешение исходника в конкретном слоте листа, dpi. */
export const effectiveDpi = (rect: CropRect, slot: SlotMm, crop: PhotoCrop): number => {
  const fit = fitOf(crop);
  const mmPerPx = fit === "cover" ? Math.max(slot.w / rect.w, slot.h / rect.h) : Math.min(slot.w / rect.w, slot.h / rect.h);
  return mmPerPx > 0 ? 25.4 / mmPerPx : 0;
};

export const maxZoomForDpi = (sourceW: number, sourceH: number, trim: TrimBox | null | undefined, crop: PhotoCrop, slot: SlotMm, minDpi = MIN_PRINT_DPI): number => {
  let lo = 1;
  let hi = 4;
  const ok = (z: number) => effectiveDpi(cropWindow(sourceW, sourceH, trim, { ...crop, zoom: z }), slot, { ...crop, zoom: z }) >= minDpi;
  if (!ok(1)) return 0;
  if (ok(4)) return 4;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) lo = mid;
    else hi = mid;
  }
  return Math.floor(lo * 100) / 100;
};
