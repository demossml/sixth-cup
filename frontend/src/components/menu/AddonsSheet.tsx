import { useEffect, useMemo, useState } from 'react'
import { Check, X } from 'lucide-react'
import {
  bumpAddon,
  clearAddonGroup,
  selectionPrice,
  type AddonOption,
  type ProductConfig,
  type Selection,
} from '../../lib/menuConfig'

type Props = {
  cfg: ProductConfig
  sel: Selection
  visible: boolean
  onChange: (sel: Selection) => void
  onClose: () => void
}

/**
 * Топпинги Drinkit: группы-чипы сверху, сетка карточек (фото + название + цена).
 * Мультивыбор: тап добавляет топпинг, повторный — убирает. Цена сразу входит в итог.
 */
export default function AddonsSheet({ cfg, sel, visible, onChange, onClose }: Props) {
  const groups = cfg.addons ?? []
  const [groupKey, setGroupKey] = useState<string>(groups[0]?.key ?? '')

  useEffect(() => {
    if (visible) setGroupKey(groups[0]?.key ?? '')
    // Сброс при каждом открытии: гость начинает с первой группы.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible])

  const group = useMemo(
    () => groups.find((g) => g.key === groupKey) ?? groups[0] ?? null,
    [groups, groupKey],
  )
  const hasChoice = !!cfg.choice && cfg.choice.options.length > 0
  if (!visible) return null
  if (!hasChoice && !groups.length) return null

  const base = cfg.volumes.find((v) => v.id === sel.volumeId)?.priceRub ?? cfg.priceRub
  const delta = Math.max(0, selectionPrice(cfg, sel) - base)

  const toggle = (o: AddonOption) => {
    if (!o.available) return
    if (o.zeroOption) {
      onChange(clearAddonGroup(cfg, sel, group?.key ?? ''))
      return
    }
    const qty = sel.addons[o.id] ?? 0
    onChange(bumpAddon(cfg, sel, o.id, qty > 0 ? -qty : 1))
  }

  const selectedCount = Object.values(sel.addons).reduce((s, n) => s + n, 0)

  return (
    <div className="fixed inset-0 z-50 flex items-end bg-ink/40" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Топпинги"
        onClick={(e) => e.stopPropagation()}
        className="guest-sheet w-full max-w-[520px] mx-auto max-h-[88vh] overflow-y-auto"
        style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
      >
        <div className="sticky top-0 z-10 px-5 pt-4 pb-3" style={{ background: 'var(--c-paper)' }}>
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[28px] leading-8 font-medium text-[color:var(--c-fg-ink)]">Топпинги</h2>
              <p className="mt-1 text-[15px] leading-5 text-[color:var(--c-fg-secondary)]">
                Можно выбрать несколько — цена добавится к итогу.
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть"
              className="w-11 h-11 rounded-full bg-white flex items-center justify-center text-[color:var(--c-fg-ink)] shrink-0"
              style={{ boxShadow: 'var(--shadow-btn)' }}
            >
              <X size={20} strokeWidth={1.75} />
            </button>
          </div>

          {hasChoice && cfg.choice && (
            <div className="mt-3">
              <p className="text-[13px] leading-[18px] font-semibold text-ink mb-1.5">{cfg.choice.title}</p>
              <div className="flex flex-wrap gap-1.5">
                {cfg.choice.options.map((o) => {
                  const active = sel.choiceId === o.id
                  return (
                    <button
                      key={o.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onChange({ ...sel, choiceId: o.id })}
                      className={`min-h-10 rounded-full px-3.5 text-[15px] leading-5 border-2 ${
                        active ? 'border-brand text-brand bg-white' : 'border-line text-ink bg-white'
                      }`}
                    >
                      {o.label}
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {groups.length > 1 && (
            <div className="mt-3 flex gap-2 overflow-x-auto scrollbar-none -mx-5 px-5">
              {groups.map((g) => (
                <button
                  key={g.key}
                  type="button"
                  aria-pressed={g.key === group?.key}
                  onClick={() => setGroupKey(g.key)}
                  className={`shrink-0 min-h-10 rounded-full px-3.5 text-[15px] leading-5 border-2 ${
                    g.key === group?.key ? 'bg-brand text-white border-brand' : 'bg-white text-ink border-line'
                  }`}
                >
                  {g.label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="px-4 pt-3">
          {group ? (
            <div className="grid grid-cols-2 gap-2.5">
              {group.options.map((o) => {
                const qty = o.zeroOption ? 0 : sel.addons[o.id] ?? 0
                const active = o.zeroOption
                  ? group.options.filter((x) => !x.zeroOption).every((x) => !(sel.addons[x.id] ?? 0))
                  : qty > 0
                return (
                  <button
                    key={o.id}
                    type="button"
                    aria-pressed={active}
                    disabled={!o.available}
                    onClick={() => toggle(o)}
                    className={`relative rounded-2xl overflow-hidden text-left border-2 transition-colors disabled:opacity-45 ${
                      active ? 'border-brand bg-brand-tint' : 'border-line bg-white'
                    }`}
                  >
                    <span className="block aspect-[4/3] bg-[color:var(--c-soft)] overflow-hidden">
                      {o.imageUrl ? (
                        <img src={o.imageUrl} alt="" className="w-full h-full object-cover" loading="lazy" />
                      ) : (
                        <span className="w-full h-full flex items-center justify-center text-[24px] font-semibold text-brand/60" aria-hidden="true">
                          {o.zeroOption ? '—' : o.name.slice(0, 1)}
                        </span>
                      )}
                    </span>
                    <span className="block px-2.5 py-2">
                      <span className="block text-[15px] leading-5 text-ink line-clamp-2 min-h-10">{o.name}</span>
                      <span className="mt-0.5 block text-[14px] leading-4 font-semibold num text-ink-secondary">
                        {o.priceRub > 0 ? `+${o.priceRub} ₽` : 'бесплатно'}
                      </span>
                    </span>
                    {qty > 0 && (
                      <span className="absolute right-2 top-2 min-w-6 h-6 px-1 rounded-full bg-brand text-white text-[12px] leading-6 font-bold text-center">
                        {qty}
                      </span>
                    )}
                    {active && o.zeroOption && (
                      <span className="absolute right-2 top-2 w-6 h-6 rounded-full bg-brand text-white flex items-center justify-center">
                        <Check size={14} strokeWidth={3} />
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          ) : (
            <p className="py-8 text-center text-[15px] text-ink-secondary">Для этого товара нет топпингов.</p>
          )}
        </div>

        <div className="sticky bottom-0 mt-3 px-4 pt-2 pb-3" style={{ background: 'var(--c-paper)', borderTop: '1px solid var(--c-line)' }}>
          <button
            type="button"
            onClick={onClose}
            className="w-full rounded-full text-white flex items-center justify-between px-5"
            style={{ height: 60, background: 'var(--c-cta)', font: '500 17px/22px var(--font-ui)' }}
          >
            <span>Готово{selectedCount > 0 ? ` · ${selectedCount}` : ''}</span>
            <span className="num">{delta > 0 ? `+${delta} ₽` : '0 ₽'}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
