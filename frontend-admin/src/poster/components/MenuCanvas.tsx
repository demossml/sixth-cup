
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { layoutDoc } from "@/lib/client/export";
import type { ImageEl } from "@/lib/layout/scene";
import type { MenuDoc } from "@/lib/model";
import { previewHeight, sceneToSvg } from "@/lib/render/svg";
import type { IconName } from "@/lib/icons";
import { usePresence } from "./presence";
import { Icon, usePrinterMargins } from "./ui";
import { useWs } from "./WorkspaceProvider";

// Холст редактора: серое поле во всю правую часть, на нём белый лист. Лист можно приближать и отдалять —
// кнопками, а на тачпаде щипком (Ctrl/⌘ + колесо). «Вписать» возвращает лист целиком в окно.

const PX_MM = 96 / 25.4; // масштаб 100 % — лист в миллиметрах, как при печати без масштабирования
const STOPS = [0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const MIN = 0.1;
const MAX = 5;
const NOTE_H = 28; // строка над листом: 20 px текста и 8 px до листа (см. .cv-fit)

export function MenuCanvas({ doc, lead }: { doc: MenuDoc; lead?: ReactNode }) {
  const { ws, fb, update } = useWs();
  const [margins, setMargins] = usePrinterMargins();
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [box, setBox] = useState({ w: 0, h: 0 });
  const scroller = useRef<HTMLDivElement>(null);

  const scene = useMemo(() => (fb ? layoutDoc(ws, doc, fb) : null), [ws, doc, fb]);
  const imageEls = useMemo(() => (scene ? scene.els.filter((e): e is ImageEl => e.kind === "image" && !!e.itemId) : []), [scene]);
  const [selectedImg, setSelectedImg] = useState<string | null>(null);
  const imgDrag = useRef<{ itemId: string; mode: "move" | "scale"; x: number; y: number; dx: number; dy: number; scale: number; startW: number; startH: number } | null>(null);
  const svg = useMemo(() => (scene ? sceneToSvg(scene, { title: doc.name, margins, autoMargins: true, overflow: true }) : ""), [scene, doc.name, margins]);
  const sheetH = scene ? previewHeight(scene) : doc.size.h;
  const pad = box.w < 520 ? 16 : 32;
  const fitNote = scene?.fit && scene.fit < 1 ? `Текст уменьшен до ${Math.round(scene.fit * 100)} %` : "";
  // строка «Текст уменьшен…» стоит прямо над листом — под неё оставляем место, чтобы лист всё равно вписывался
  const above = fitNote ? NOTE_H : 0;
  const fit = box.w && box.h ? Math.max(MIN, Math.min((box.w - 2 * pad) / (doc.size.w * PX_MM), (box.h - 2 * pad - above) / (sheetH * PX_MM))) : 0;
  const scale = zoom === "fit" ? fit : zoom;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    // щипок на тачпаде приходит как колесо с Ctrl; слушатель не пассивный, чтобы не зумилась вся страница
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom(Math.min(MAX, Math.max(MIN, scaleRef.current * Math.exp(-e.deltaY * 0.01))));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, []);

  // приближенный лист двигают зажатой кнопкой мыши (левой или средней), как в Figma; тачпад, колесо и палец — как обычно
  const [pannable, setPannable] = useState(false);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) setPannable(el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
  });
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const panStart = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = scroller.current;
    if (!el || e.pointerType !== "mouse" || (e.button !== 0 && e.button !== 1) || !pannable) return;
    e.preventDefault(); // без выделения текста листа и без автопрокрутки средней кнопкой
    el.focus({ preventScroll: true }); // стрелки и пробел дальше листают лист
    pan.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
    el.setPointerCapture(e.pointerId);
    el.classList.add("panning");
  };
  const panMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = scroller.current;
    const p = pan.current;
    if (!el || !p) return;
    el.scrollLeft = p.left - (e.clientX - p.x);
    el.scrollTop = p.top - (e.clientY - p.y);
  };
  const panEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!pan.current) return;
    pan.current = null;
    const el = scroller.current;
    if (el?.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    el?.classList.remove("panning");
  };

  const updatePlacement = (itemId: string, patch: { dx?: number; dy?: number; scale?: number }) => {
    update((w) => {
      for (const g of w.groups) {
        const it = g.items.find((x) => x.id === itemId);
        if (!it?.photo) continue;
        const cur = { dx: 0, dy: 0, scale: 1, ...it.photo.placement, ...patch };
        it.photo.placement = { dx: cur.dx, dy: cur.dy, scale: Math.min(3, Math.max(0.2, cur.scale)) };
        break;
      }
    });
  };
  const startImg = (ev: ReactPointerEvent<HTMLElement>, img: ImageEl, mode: "move" | "scale") => {
    if (!img.itemId) return;
    ev.preventDefault(); ev.stopPropagation();
    setSelectedImg(img.itemId);
    let p = { dx: 0, dy: 0, scale: 1 };
    for (const g of ws.groups) {
      const it = g.items.find((x) => x.id === img.itemId);
      if (it?.photo) { p = { dx: 0, dy: 0, scale: 1, ...it.photo.placement }; break; }
    }
    imgDrag.current = { itemId: img.itemId, mode, x: ev.clientX, y: ev.clientY, dx: p.dx, dy: p.dy, scale: p.scale, startW: img.w, startH: img.h };
    (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
  };
  const moveImg = (ev: ReactPointerEvent<HTMLDivElement>) => {
    const d = imgDrag.current;
    if (!d) return;
    const k = PX_MM * scaleRef.current;
    if (!k) return;
    const dxMm = (ev.clientX - d.x) / k;
    const dyMm = (ev.clientY - d.y) / k;
    if (d.mode === "move") updatePlacement(d.itemId, { dx: d.dx + dxMm, dy: d.dy + dyMm });
    else {
      const f = Math.max((d.startW + dxMm) / d.startW, (d.startH + dyMm) / d.startH, 0.02);
      updatePlacement(d.itemId, { scale: d.scale * f });
    }
  };
  const endImg = (ev: ReactPointerEvent<HTMLDivElement>) => {
    if (!imgDrag.current) return;
    imgDrag.current = null;
    const el = ev.currentTarget as HTMLElement;
    if (el.hasPointerCapture(ev.pointerId)) el.releasePointerCapture(ev.pointerId);
  };
  const resetImg = (itemId: string) => updatePlacement(itemId, { dx: 0, dy: 0, scale: 1 });

  const step = (dir: 1 | -1) => {
    const next = dir > 0 ? STOPS.find((s) => s > scale * 1.02) : [...STOPS].reverse().find((s) => s < scale * 0.98);
    if (next) setZoom(next);
  };

  return (
    <section className="cv" aria-label="Лист меню">
      <div className="cv-bar">
        {lead}
        <div className="cv-zoom" role="group" aria-label="Масштаб листа">
          <button className="cv-btn" onClick={() => step(-1)} disabled={scale <= STOPS[0]} aria-label="Отдалить">
            <Icon name="minus" size={16} />
          </button>
          <output className="cv-pct" aria-live="off">
            {scale ? `${Math.round(scale * 100)} %` : "…"}
          </output>
          <button className="cv-btn" onClick={() => step(1)} disabled={scale >= STOPS[STOPS.length - 1]} aria-label="Приблизить">
            <Icon name="plus" size={16} />
          </button>
          <button className={`cv-btn text ${zoom === "fit" ? "on" : ""}`} aria-pressed={zoom === "fit"} onClick={() => setZoom("fit")}>
            Вписать
          </button>
          {imageEls.length > 0 && <span className="cv-img-hint">Фото: тяните на листе · угол — размер</span>}
        </div>
      </div>
      {scene && scene.warnings.length > 0 && (
        <ul className="cv-notes" role="status">
          {scene.warnings.map((w) => (
            <li key={w} className="warn">
              {w}
            </li>
          ))}
        </ul>
      )}
      <div
        className={`cv-scroll ${pannable ? "can-pan" : ""}`}
        ref={scroller}
        tabIndex={0}
        aria-label="Лист, прокручивается"
        onPointerDown={panStart}
        onPointerMove={panMove}
        onPointerUp={panEnd}
        onPointerCancel={panEnd}
        onLostPointerCapture={panEnd}
      >
        <div className="cv-sheet" style={{ padding: pad }}>
          {fitNote && scale > 0 && (
            <p className="cv-fit" role="status" style={{ width: doc.size.w * PX_MM * scale }}>
              {fitNote}
              <span className="cv-long">, чтобы меню поместилось на лист</span>
            </p>
          )}
          <div
            className={`paper ${scene && sheetH > scene.h ? "over" : ""}`}
            style={{ width: scale ? doc.size.w * PX_MM * scale : undefined, aspectRatio: `${doc.size.w} / ${sheetH}`, visibility: scale ? "visible" : "hidden" }}
          >
            {scene ? <div className="paper-svg" dangerouslySetInnerHTML={{ __html: svg }} /> : <div className="paper-loading">Загружаю шрифты…</div>}
            {scene && scale > 0 && imageEls.length > 0 && (
              <div className="cv-img-layer">
                {imageEls.map((img) => (
                  <div
                    key={img.itemId}
                    className={`cv-img-box ${selectedImg === img.itemId ? "selected" : ""}`}
                    style={{ left: img.x * PX_MM * scale, top: img.y * PX_MM * scale, width: img.w * PX_MM * scale, height: img.h * PX_MM * scale }}
                    tabIndex={0}
                    aria-label="Фото на листе: перетащите, угол — размер, двойной клик — сброс"
                    onPointerDown={(ev) => startImg(ev, img, "move")}
                    onPointerMove={moveImg}
                    onPointerUp={endImg}
                    onPointerCancel={endImg}
                    onDoubleClick={() => img.itemId && resetImg(img.itemId)}
                    onKeyDown={(ev) => {
                      if (!img.itemId) return;
                      if (ev.key === "Escape") { setSelectedImg(null); return; }
                      if (ev.key === "Enter") { resetImg(img.itemId); return; }
                      let cur = { dx: 0, dy: 0, scale: 1 };
                      for (const g of ws.groups) {
                        const it = g.items.find((x) => x.id === img.itemId);
                        if (it?.photo) { cur = { dx: 0, dy: 0, scale: 1, ...it.photo.placement }; break; }
                      }
                      const step = ev.shiftKey ? 5 : 1;
                      if (ev.key === "ArrowLeft") { ev.preventDefault(); updatePlacement(img.itemId, { dx: cur.dx - step }); }
                      else if (ev.key === "ArrowRight") { ev.preventDefault(); updatePlacement(img.itemId, { dx: cur.dx + step }); }
                      else if (ev.key === "ArrowUp") { ev.preventDefault(); updatePlacement(img.itemId, { dy: cur.dy - step }); }
                      else if (ev.key === "ArrowDown") { ev.preventDefault(); updatePlacement(img.itemId, { dy: cur.dy + step }); }
                      else if (ev.key === "+" || ev.key === "=") { ev.preventDefault(); updatePlacement(img.itemId, { scale: cur.scale * 1.05 }); }
                      else if (ev.key === "-") { ev.preventDefault(); updatePlacement(img.itemId, { scale: cur.scale / 1.05 }); }
                    }}
                  >
                    {selectedImg === img.itemId && <span className="cv-img-handle" data-handle="scale" onPointerDown={(ev) => startImg(ev, img, "scale")} />}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      {/* «Поля принтера» — в левом нижнем углу холста, напротив «?»; подсказка «i» открывается вверх */}
      <span className="cv-margins">
        <label className="switch">
          <input type="checkbox" className="toggle" aria-label="Поля принтера" checked={margins} onChange={(e) => setMargins(e.target.checked)} />
          <span>
            Поля<span className="cv-long"> принтера</span>
          </span>
        </label>
        <InfoTip label="Что такое поля принтера" up>
          Край листа {scene?.margin ?? 5} мм, который обычный принтер не печатает. Если туда что-то заехало, край станет красным сам.
        </InfoTip>
      </span>
      {/* легенда управления таблицами — за кнопкой «?» в правом нижнем углу холста */}
      <span className="cv-help">
        <InfoTip label="Помощь: как работать с таблицами" icon="help" up>
          <span className="help-title">Управление таблицами</span>
          <span className="help-row">
            <span><kbd>↑</kbd> <kbd>↓</kbd> <kbd>←</kbd> <kbd>→</kbd></span>
            <span>по ячейкам</span>
          </span>
          <span className="help-row">
            <span><kbd>Enter</kbd></span>
            <span>на строку ниже</span>
          </span>
          <span className="help-row">
            <span><kbd>Alt</kbd> + <kbd>↑</kbd> <kbd>↓</kbd></span>
            <span>переставить строку</span>
          </span>
          <span className="help-row">
            <span><kbd>F2</kbd> или цифры</span>
            <span>изменить цену из базы</span>
          </span>
          <span className="help-row">
            <span><Icon name="grip" size={16} /></span>
            <span>перетащить строку внутри таблицы и в другую таблицу</span>
          </span>
        </InfoTip>
      </span>
    </section>
  );
}

/**
 * Кнопка с белой подсказкой («i», «?»): открывается наведением, фокусом и тапом, закрывается уходом, Esc и тапом мимо.
 * up — подсказка над кнопкой (кнопка внизу холста).
 */
function InfoTip({ label, icon = "info", up, children }: { label: string; icon?: IconName; up?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { mounted, closing } = usePresence(open);
  const id = useId();
  return (
    <span className="tip" onPointerEnter={(e) => e.pointerType === "mouse" && setOpen(true)} onPointerLeave={(e) => e.pointerType === "mouse" && setOpen(false)}>
      <button
        type="button"
        className="tip-btn"
        aria-label={label}
        aria-describedby={open ? id : undefined}
        onClick={() => setOpen(true)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
      >
        <Icon name={icon} size={16} />
      </button>
      {mounted && (
        <span role="tooltip" id={id} className={`tip-box${up ? " up" : ""}`} data-closing={closing || undefined}>
          {children}
        </span>
      )}
    </span>
  );
}
