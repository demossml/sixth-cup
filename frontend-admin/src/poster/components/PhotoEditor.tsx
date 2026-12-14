import { useEffect, useMemo, useRef, useState } from "react";
import { assetUrl, cropPosterMedia, uploadPosterMedia } from "@/lib/client/media";
import {
  cropWindow, effectiveDpi, maxZoomForDpi, MIN_PRINT_DPI, seasonalSlotMm,
  type PhotoAspect, type PhotoCrop, type PhotoFit, type TrimBox,
} from "@sixth-cup/menu-core/photoCrop";
import type { ItemPhoto } from "@/lib/model";
import { Icon, Sheet } from "./ui";
import { useWs } from "./WorkspaceProvider";

type Props = { groupId: string; itemId: string; onClose: () => void };

const DEFAULT_CROP = (aspect: PhotoAspect): ItemPhoto["crop"] => ({
  zoom: 1, x: 0.5, y: 0.5, rotation: 0, aspect, fit: "contain", background: "#fff",
});

const ASPECT_LABEL: Record<PhotoAspect, string> = { "4:5": "Карточка 4:5", "3:2": "Широкий 3:2", "1:1": "Плитка 1:1" };

/** Рисует точный кадр на canvas: source -> trim -> cropWindow -> rotate -> contain/cover. */
function drawCrop(canvas: HTMLCanvasElement, img: HTMLImageElement, photo: ItemPhoto, crop: ItemPhoto["crop"]) {
  const sw = photo.sourceWidth ?? img.naturalWidth;
  const sh = photo.sourceHeight ?? img.naturalHeight;
  const trim: TrimBox = photo.trimBox ?? { x: 0, y: 0, w: sw, h: sh };
  const rect = cropWindow(sw, sh, trim, crop as PhotoCrop);
  const aspect = crop.aspect === "4:5" ? 4 / 5 : crop.aspect === "3:2" ? 3 / 2 : 1;
  const W = 720;
  const H = Math.round(W / aspect);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, W, H);

  // 1. Вырезаем окно из исходника во временный canvas (не больше 1600px, чтобы не жрать память).
  const scale = Math.min(1, 1600 / Math.max(rect.w, rect.h));
  const cw = Math.max(1, Math.round(rect.w * scale));
  const ch = Math.max(1, Math.round(rect.h * scale));
  const srcCanvas = document.createElement("canvas");
  srcCanvas.width = cw;
  srcCanvas.height = ch;
  const sctx = srcCanvas.getContext("2d");
  if (!sctx) return;
  sctx.drawImage(img, rect.x, rect.y, rect.w, rect.h, 0, 0, cw, ch);

  // 2. Поворот вокруг центра с белым фоном.
  const angle = (crop.rotation * Math.PI) / 180;
  const rotW = Math.max(1, Math.round(Math.abs(cw * Math.cos(angle)) + Math.abs(ch * Math.sin(angle))));
  const rotH = Math.max(1, Math.round(Math.abs(cw * Math.sin(angle)) + Math.abs(ch * Math.cos(angle))));
  const rotCanvas = document.createElement("canvas");
  rotCanvas.width = rotW;
  rotCanvas.height = rotH;
  const rctx = rotCanvas.getContext("2d");
  if (!rctx) return;
  rctx.fillStyle = "#fff";
  rctx.fillRect(0, 0, rotW, rotH);
  rctx.translate(rotW / 2, rotH / 2);
  rctx.rotate(angle);
  rctx.drawImage(srcCanvas, -cw / 2, -ch / 2);

  // 3. Вписываем в рамку: contain оставляет белые поля, cover заполняет и обрезает края.
  const fit = crop.fit === "cover" ? "cover" : "contain";
  const k = fit === "cover" ? Math.max(W / rotW, H / rotH) : Math.min(W / rotW, H / rotH);
  const dw = rotW * k;
  const dh = rotH * k;
  ctx.drawImage(rotCanvas, (W - dw) / 2, (H - dh) / 2, dw, dh);
}

export function PhotoEditor({ groupId, itemId, onClose }: Props) {
  const { ws, update, offerUndo } = useWs();
  const group = ws.groups.find((g) => g.id === groupId);
  const item = group?.items.find((i) => i.id === itemId);
  const style = group?.style;
  const seasonal = style === "seasonalCards" || style === "seasonalHero" || style === "seasonalStrip";
  const slot = seasonalSlotMm(seasonal ? style : "seasonalCards");
  const defaultAspect: PhotoAspect = style === "seasonalStrip" ? "1:1" : "4:5";
  const [photo, setPhoto] = useState<ItemPhoto | undefined>(item?.photo);
  const [crop, setCrop] = useState<ItemPhoto["crop"]>(item?.photo?.crop ?? DEFAULT_CROP(defaultAspect));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>(item?.photo?.warnings ?? []);
  const [autoUpscale, setAutoUpscale] = useState(true);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [imgTick, setImgTick] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; crop: ItemPhoto["crop"] } | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ dist: number; zoom: number } | null>(null);
  const before = useRef(ws);

  const sourceW = photo?.sourceWidth ?? img?.naturalWidth ?? 0;
  const sourceH = photo?.sourceHeight ?? img?.naturalHeight ?? 0;
  const trim: TrimBox = photo?.trimBox ?? { x: 0, y: 0, w: sourceW, h: sourceH };
  const rect = useMemo(() => (photo && sourceW ? cropWindow(sourceW, sourceH, trim, crop as PhotoCrop) : null), [photo, sourceW, sourceH, trim.x, trim.y, trim.w, trim.h, crop]);
  const dpi = rect ? Math.round(effectiveDpi(rect, slot, crop as PhotoCrop)) : 0;
  const qualityLow = !!photo && dpi > 0 && dpi < MIN_PRINT_DPI;
  const blocked = qualityLow && !autoUpscale;
  const maxZoom = photo && sourceW ? maxZoomForDpi(sourceW, sourceH, trim, crop as PhotoCrop, slot) : 4;
  const aspect = crop.aspect === "4:5" ? 4 / 5 : crop.aspect === "3:2" ? 3 / 2 : 1;

  useEffect(() => {
    if (!photo) { setImg(null); return; }
    const src = assetUrl(photo.sourceUrl || photo.previewUrl);
    const next = new Image();
    next.onload = () => { setImg(next); setImgTick((n) => n + 1); };
    next.onerror = () => setError("Не удалось загрузить исходник фото");
    next.src = src;
    return () => { next.onload = null; next.onerror = null; };
  }, [photo?.assetId, photo?.sourceUrl, photo?.previewUrl]);

  useEffect(() => {
    if (!canvasRef.current || !img || !photo) return;
    drawCrop(canvasRef.current, img, photo, crop);
  }, [img, imgTick, photo, crop, aspect]);

  const savePhoto = (next: ItemPhoto | undefined) => {
    update((w) => {
      const it = w.groups.find((g) => g.id === groupId)?.items.find((i) => i.id === itemId);
      if (!it) return;
      if (next) it.photo = next;
      else delete it.photo;
    });
  };

  const upload = async (file: File) => {
    setBusy(true); setError(null);
    try {
      const r = await uploadPosterMedia(file);
      setPhoto(r.photo);
      setCrop({ ...r.photo.crop, aspect: defaultAspect, fit: r.photo.crop.fit ?? "contain" });
      setWarnings(r.warnings);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось загрузить фото");
    } finally { setBusy(false); }
  };

  const applyCrop = async () => {
    if (!photo) return;
    if (blocked) { setError(`Недостаточно разрешения: ${dpi} dpi. Минимум ${MIN_PRINT_DPI} dpi — уменьшите зум, включите автоулучшение или замените фото.`); return; }
    setBusy(true); setError(null);
    try {
      const r = await cropPosterMedia(photo.assetId, crop, slot, autoUpscale);
      const nextPhoto = { ...r.photo, placement: photo.placement };
      setPhoto(nextPhoto);
      setCrop(nextPhoto.crop);
      setWarnings(r.warnings);
      savePhoto(nextPhoto);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось обрезать фото");
    } finally { setBusy(false); }
  };

  const remove = () => {
    offerUndo("Фото сезонной позиции удалено", before.current);
    savePhoto(undefined);
    onClose();
  };

  const setCropClamped = (patch: Partial<ItemPhoto["crop"]>) => {
    setCrop((c) => {
      const next = { ...c, ...patch };
      next.zoom = Math.min(4, Math.max(1, Number(next.zoom) || 1));
      next.x = Math.min(1, Math.max(0, Number(next.x) || 0));
      next.y = Math.min(1, Math.max(0, Number(next.y) || 0));
      next.rotation = Math.min(15, Math.max(-15, Number(next.rotation) || 0));
      return next;
    });
    setError(null);
  };

  const resetAuto = () => setCropClamped({ zoom: 1, x: 0.5, y: 0.5, rotation: 0, fit: "contain" });

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!photo) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: crop.zoom };
      drag.current = null;
      return;
    }
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, crop };
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2 && pinch.current) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch.current.dist > 0) setCropClamped({ zoom: pinch.current.zoom * (dist / pinch.current.dist) });
      return;
    }
    const d = drag.current;
    if (!d || d.id !== e.pointerId || !rect || !canvasRef.current) return;
    const box = canvasRef.current.getBoundingClientRect();
    const frameW = box.width || 1;
    const fit = crop.fit === "cover" ? "cover" : "contain";
    const rot = (crop.rotation * Math.PI) / 180;
    const rw = Math.abs(rect.w * Math.cos(rot)) + Math.abs(rect.h * Math.sin(rot));
    const rh = Math.abs(rect.w * Math.sin(rot)) + Math.abs(rect.h * Math.cos(rot));
    const k = fit === "cover" ? Math.max(frameW / rw, (frameW / aspect) / rh) : Math.min(frameW / rw, (frameW / aspect) / rh);
    const dx = (e.clientX - d.x) / Math.max(1, rw * k);
    const dy = (e.clientY - d.y) / Math.max(1, rh * k);
    setCropClamped({ x: d.crop.x - dx, y: d.crop.y - dy });
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (drag.current?.id === e.pointerId) drag.current = null;
  };

  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (!photo) return;
    e.preventDefault();
    setCropClamped({ zoom: crop.zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08) });
  };

  const onKey = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (e.key === "+" || e.key === "=") { e.preventDefault(); setCropClamped({ zoom: crop.zoom * 1.1 }); }
    else if (e.key === "-") { e.preventDefault(); setCropClamped({ zoom: crop.zoom / 1.1 }); }
    else if (e.key === "0") { e.preventDefault(); resetAuto(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); setCropClamped({ x: crop.x - 0.02 }); }
    else if (e.key === "ArrowRight") { e.preventDefault(); setCropClamped({ x: crop.x + 0.02 }); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setCropClamped({ y: crop.y - 0.02 }); }
    else if (e.key === "ArrowDown") { e.preventDefault(); setCropClamped({ y: crop.y + 0.02 }); }
  };

  const aspectOptions: PhotoAspect[] = useMemo(() => {
    const base: PhotoAspect[] = [defaultAspect];
    if (photo?.crop.aspect && !base.includes(photo.crop.aspect)) base.push(photo.crop.aspect);
    return base;
  }, [defaultAspect, photo?.crop.aspect]);

  return (
    <Sheet title={item ? `Фото · ${item.name || "позиция"}` : "Фото"} onClose={onClose} footer={
      <>
        <button type="button" className="btn" onClick={onClose}>Готово</button>
        {photo && <button type="button" className="btn" onClick={remove}>Удалить фото</button>}
        {photo && <button type="button" className="btn primary" onClick={() => void applyCrop()} disabled={busy || blocked} title={blocked ? "Разрешение ниже 300 dpi" : "Сохранить кадр"}>{busy ? "Обрабатываю…" : blocked ? `Низкое разрешение · ${dpi} dpi` : qualityLow ? "Улучшить и применить" : "Применить кадр"}</button>}
      </>
    }>
      <div className="pe pe2">
        <div className="pe-stage" ref={stageRef}>
          {photo && img ? (
            <canvas
              ref={canvasRef}
              className="pe-canvas"
              tabIndex={0}
              aria-label="Кадр фото. Перетаскивайте мышью, зум колесом или +/−, стрелки — сдвиг"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onWheel={onWheel}
              onKeyDown={onKey}
            />
          ) : (
            <button type="button" className="pe-drop" onClick={() => fileRef.current?.click()} disabled={busy}>
              <Icon name="plus" size={22} />
              <b>{busy ? "Загружаю…" : "Загрузить JPEG/PNG"}</b>
              <span>Фон станет белым, лишние поля обрежутся</span>
            </button>
          )}
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(f); }} />
        </div>
        {photo && (
          <>
            <div className="pe-actions">
              <button type="button" className="btn" onClick={() => fileRef.current?.click()} disabled={busy}>Заменить</button>
              <button type="button" className="btn" onClick={resetAuto} disabled={busy}>Авто</button>
              <button type="button" className="btn" onClick={() => setCropClamped({ x: 0.5, y: 0.5 })} disabled={busy}>По центру</button>
              <button type="button" className="btn" onClick={() => setCropClamped(photo.crop)} disabled={busy}>Сбросить</button>
            </div>
            <div className="pe-meta">
              <span className={qualityLow ? (autoUpscale ? "pe-dpi warn" : "pe-dpi low") : "pe-dpi"}>≈ {dpi} dpi · минимум {MIN_PRINT_DPI}</span>
              {qualityLow && maxZoom > 0 && <span className="pe-limit">зум ≤ {maxZoom.toFixed(2)}×</span>}
              {photo.upscaled && <span className="pe-limit">увеличено программно</span>}
            </div>
            {qualityLow && (
              <label className="pe-auto">
                <input type="checkbox" checked={autoUpscale} onChange={(e) => setAutoUpscale(e.target.checked)} />
                <span>Улучшать разрешение автоматически (Lanczos)</span>
              </label>
            )}
            <div className="pe-grid">
              <label className="field">
                <span>Пропорции</span>
                <select className="text-input" value={crop.aspect} onChange={(e) => setCropClamped({ aspect: e.target.value as PhotoAspect })}>
                  {aspectOptions.map((a) => <option key={a} value={a}>{ASPECT_LABEL[a]}</option>)}
                </select>
              </label>
              <label className="field">
                <span>Вписывание</span>
                <select className="text-input" value={crop.fit ?? "contain"} onChange={(e) => setCropClamped({ fit: e.target.value as PhotoFit })}>
                  <option value="contain">Вписать (весь напиток)</option>
                  <option value="cover">Заполнить рамку</option>
                </select>
              </label>
              <label className="field"><span>Зум · {crop.zoom.toFixed(2)}×</span><input type="range" min="1" max="4" step="0.02" value={crop.zoom} onChange={(e) => setCropClamped({ zoom: Number(e.target.value) })} /></label>
              <label className="field"><span>Фокус X</span><input type="range" min="0" max="1" step="0.01" value={crop.x} onChange={(e) => setCropClamped({ x: Number(e.target.value) })} /></label>
              <label className="field"><span>Фокус Y</span><input type="range" min="0" max="1" step="0.01" value={crop.y} onChange={(e) => setCropClamped({ y: Number(e.target.value) })} /></label>
              <label className="field"><span>Поворот · {crop.rotation.toFixed(1)}°</span><input type="range" min="-15" max="15" step="0.5" value={crop.rotation} onChange={(e) => setCropClamped({ rotation: Number(e.target.value) })} /></label>
            </div>
          </>
        )}
        {error && <p className="warn-line" role="alert">{error}</p>}
        {qualityLow && !error && (autoUpscale
          ? <p className="warn-line pe-warn">Разрешение исходника ниже {MIN_PRINT_DPI} dpi. При применении будет автоматически увеличено (Lanczos); реальная детализация не восстановится.</p>
          : <p className="warn-line">Разрешение ниже {MIN_PRINT_DPI} dpi. Уменьшите зум, включите автоулучшение или замените фото, иначе печать будет недоступна.</p>)}
        {warnings.filter((w) => !w.startsWith("Низкое разрешение")).map((w) => <p className="warn-line" key={w}>{w}</p>)}
        <p className="hint">Тяните фото мышью/пальцем · колесо — зум · +/− и стрелки с клавиатуры · 0 — авто. Оригинал сохраняется.</p>
      </div>
    </Sheet>
  );
}
