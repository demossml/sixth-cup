import { useRef, useState } from "react";
import { assetUrl, cropPosterMedia, uploadPosterMedia } from "@/lib/client/media";
import type { ItemPhoto } from "@/lib/model";
import { Icon, Sheet } from "./ui";
import { useWs } from "./WorkspaceProvider";

type Props = { groupId: string; itemId: string; onClose: () => void };

const label = (a: ItemPhoto["crop"]["aspect"]) => (a === "4:5" ? "Карточка 4:5" : a === "3:2" ? "Hero 3:2" : "Плитка 1:1");

export function PhotoEditor({ groupId, itemId, onClose }: Props) {
  const { ws, update, offerUndo } = useWs();
  const item = ws.groups.find((g) => g.id === groupId)?.items.find((i) => i.id === itemId);
  const [photo, setPhoto] = useState<ItemPhoto | undefined>(item?.photo);
  const [crop, setCrop] = useState<ItemPhoto["crop"]>(item?.photo?.crop ?? { zoom: 1, x: 0.5, y: 0.5, rotation: 0, aspect: "4:5", background: "#fff" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);
  const before = useRef(ws);

  const savePhoto = (next: ItemPhoto | undefined) => {
    update((w) => {
      const it = w.groups.find((g) => g.id === groupId)?.items.find((i) => i.id === itemId);
      if (!it) return;
      if (next) it.photo = next;
      else delete it.photo;
    });
  };

  const upload = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const r = await uploadPosterMedia(file);
      setPhoto(r.photo);
      setCrop(r.photo.crop);
      setWarnings(r.warnings);
      savePhoto(r.photo);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось загрузить фото");
    } finally {
      setBusy(false);
    }
  };

  const applyCrop = async () => {
    if (!photo) return;
    setBusy(true);
    setError(null);
    try {
      const r = await cropPosterMedia(photo.assetId, crop);
      setPhoto(r.photo);
      setCrop(r.photo.crop);
      setWarnings(r.warnings);
      savePhoto(r.photo);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось обрезать фото");
    } finally {
      setBusy(false);
    }
  };

  const remove = () => {
    offerUndo("Фото сезонной позиции удалено", before.current);
    savePhoto(undefined);
    onClose();
  };

  return (
    <Sheet title={item ? `Фото · ${item.name || "позиция"}` : "Фото"} onClose={onClose} footer={
      <>
        <button type="button" className="btn" onClick={onClose}>Готово</button>
        {photo && <button type="button" className="btn" onClick={remove}>Удалить фото</button>}
      </>
    }>
      <div className="pe">
        <div className="pe-stage">
          {photo ? (
            <img
              src={assetUrl(photo.previewUrl)}
              alt={item?.name ?? "Фото"}
              style={{ transform: `scale(${crop.zoom}) translate(${(crop.x - 0.5) * -20}%, ${(crop.y - 0.5) * -20}%) rotate(${crop.rotation}deg)` }}
            />
          ) : (
            <button type="button" className="pe-drop" onClick={() => fileRef.current?.click()} disabled={busy}>
              <Icon name="plus" size={22} />
              <b>Загрузить JPEG/PNG</b>
              <span>Фон станет белым, лишние поля обрежутся</span>
            </button>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void upload(f);
            }}
          />
        </div>
        {photo && (
          <>
            <div className="pe-actions">
              <button type="button" className="btn" onClick={() => fileRef.current?.click()} disabled={busy}>Заменить</button>
              <button type="button" className="btn" onClick={() => setCrop({ ...photo.crop, zoom: 1, x: 0.5, y: 0.5, rotation: 0 })} disabled={busy}>Сбросить</button>
              <button type="button" className="btn primary" onClick={() => void applyCrop()} disabled={busy}>{busy ? "Обрабатываю…" : "Применить кадр"}</button>
            </div>
            <label className="field">
              <span>Пропорции</span>
              <select className="text-input" value={crop.aspect} onChange={(e) => setCrop({ ...crop, aspect: e.target.value as ItemPhoto["crop"]["aspect"] })}>
                {(["4:5", "3:2", "1:1"] as const).map((a) => <option key={a} value={a}>{label(a)}</option>)}
              </select>
            </label>
            <label className="field"><span>Зум · {crop.zoom.toFixed(2)}×</span><input type="range" min="1" max="3" step="0.05" value={crop.zoom} onChange={(e) => setCrop({ ...crop, zoom: Number(e.target.value) })} /></label>
            <label className="field"><span>Фокус по горизонтали</span><input type="range" min="0" max="1" step="0.01" value={crop.x} onChange={(e) => setCrop({ ...crop, x: Number(e.target.value) })} /></label>
            <label className="field"><span>Фокус по вертикали</span><input type="range" min="0" max="1" step="0.01" value={crop.y} onChange={(e) => setCrop({ ...crop, y: Number(e.target.value) })} /></label>
            <label className="field"><span>Поворот · {crop.rotation.toFixed(1)}°</span><input type="range" min="-15" max="15" step="0.5" value={crop.rotation} onChange={(e) => setCrop({ ...crop, rotation: Number(e.target.value) })} /></label>
          </>
        )}
        {error && <p className="warn-line" role="alert">{error}</p>}
        {warnings.map((w) => <p className="warn-line" key={w}>{w}</p>)}
        <p className="hint">Оригинал сохраняется. Кадр можно менять сколько угодно без потери качества.</p>
      </div>
    </Sheet>
  );
}
