import { useEffect, useMemo, useState } from 'react'
import { Check, Minus, Plus } from 'lucide-react'
import { AppIcon } from '../../lib/icons'
import {
  bumpAddon,
  clearAddonGroup,
  toggleAddonOption,
  isChoiceAddon,
  type ProductConfig,
  type Selection,
} from '../../lib/menuConfig'

type Option = {
  id: number
  name: string
  priceRub: number
  available: boolean
  imageUrl?: string | null
  zeroOption?: boolean
  maxCount?: number
  isDefault?: boolean
}

type OptionGroup = {
  key: string
  label: string
  iconKey: string
  selectionMode: 'single' | 'multiple'
  required: boolean
  kind: 'addon' | 'milk' | 'choice'
  options: Option[]
}

type Props = {
  cfg: ProductConfig
  sel: Selection
  onChange: (selection: Selection) => void
}

export default function ProductOptions({ cfg, sel, onChange }: Props) {
  const groups = useMemo<OptionGroup[]>(() => [
    ...(cfg.milk && cfg.milk.options.length > 0 ? [{
      key: 'milk',
      label: 'Молоко',
      iconKey: 'Milk',
      selectionMode: 'single' as const,
      required: cfg.milk.required,
      kind: 'milk' as const,
      options: cfg.milk.options.map((option) => ({
        id: option.id,
        name: option.label,
        priceRub: option.priceRub,
        available: option.available,
      })),
    }] : []),
    ...(cfg.choice && cfg.choice.options.length > 0 ? [{
      key: 'choice',
      label: cfg.choice.title,
      iconKey: 'Sparkles',
      selectionMode: 'single' as const,
      required: false,
      kind: 'choice' as const,
      options: cfg.choice.options.map((option) => ({
        id: option.id,
        name: option.label,
        priceRub: 0,
        available: true,
      })),
    }] : []),
    ...(cfg.addons ?? []).flatMap((group) => {
      const options = group.options
        .filter((option) => !isChoiceAddon(cfg, option.name))
        .map((option) => ({
          id: option.id,
          name: option.name,
          priceRub: option.priceRub,
          available: option.available,
          imageUrl: option.imageUrl,
          zeroOption: option.zeroOption,
          maxCount: option.maxCount,
          isDefault: option.isDefault,
        }))
      return options.length
        ? [{
            key: group.key,
            label: group.label,
            iconKey: group.iconKey ?? 'Coffee',
            selectionMode: group.selectionMode ?? 'multiple',
            required: group.required,
            kind: 'addon' as const,
            options,
          }]
        : []
    }),
  ], [cfg])

  const [activeKey, setActiveKey] = useState('')
  useEffect(() => {
    setActiveKey(groups[0]?.key ?? '')
  }, [cfg.productId, groups])

  const activeGroup = groups.find((group) => group.key === activeKey) ?? null
  if (!groups.length) return null

  const selectedQuantity = (group: OptionGroup, option: Option): number => {
    if (group.kind === 'addon') {
      if (option.zeroOption) {
        return option.isDefault && group.options.every((item) => item.zeroOption || !(sel.addons[item.id] ?? 0)) ? 1 : 0
      }
      return sel.addons[option.id] ?? 0
    }
    if (group.kind === 'milk') return sel.milkId === option.id ? 1 : 0
    return sel.choiceId === option.id ? 1 : 0
  }

  const select = (group: OptionGroup, option: Option) => {
    if (!option.available) return
    if (group.kind === 'addon') {
      onChange(group.selectionMode === 'single'
        ? toggleAddonOption(cfg, sel, group.key, option.id)
        : option.zeroOption
          ? clearAddonGroup(cfg, sel, group.key)
          : bumpAddon(cfg, sel, option.id, 1))
      return
    }
    if (group.kind === 'milk') {
      onChange({ ...sel, milkId: sel.milkId === option.id && !group.required ? null : option.id })
      return
    }
    onChange({ ...sel, choiceId: sel.choiceId === option.id ? null : option.id })
  }

  const decrement = (group: OptionGroup, option: Option) => {
    if (group.kind === 'addon') onChange(bumpAddon(cfg, sel, option.id, -1))
  }

  const groupCount = (group: OptionGroup) =>
    group.options.reduce((sum, option) => sum + selectedQuantity(group, option), 0)

  return (
    <section className="product-options" aria-label="Настройка напитка">
      {activeGroup && (
        <div className="product-options__items" aria-live="polite">
          <h2 className="product-options__heading">{activeGroup.label}</h2>
          <div className="product-options__grid">
            {activeGroup.options.map((option) => {
              const quantity = selectedQuantity(activeGroup, option)
              const selected = quantity > 0
              const single = activeGroup.selectionMode === 'single'
              const cardContent = (
                <>
                  <span className="product-options__image">
                    {option.imageUrl ? (
                      <img src={option.imageUrl} alt="" loading="lazy" />
                    ) : (
                      <AppIcon name={activeGroup.iconKey} size={28} aria-hidden="true" />
                    )}
                  </span>
                  <span className="product-options__name">{option.name}</span>
                  <span className="product-options__price">
                    {option.priceRub > 0 ? `+${option.priceRub} ₽` : 'Без доплаты'}
                  </span>
                </>
              )
              return (
                <div
                  key={`${activeGroup.key}:${option.id}`}
                  className={`product-option-card${selected ? ' is-selected' : ''}${!option.available ? ' is-unavailable' : ''}`}
                >
                  {single ? (
                    <button
                      type="button"
                      className="product-option-card__single"
                      aria-pressed={selected}
                      disabled={!option.available}
                      onClick={() => select(activeGroup, option)}
                    >
                      {cardContent}
                      <span className="product-option-card__mark" aria-hidden="true">
                        {selected ? <Check size={18} strokeWidth={2.5} /> : <Plus size={18} strokeWidth={2} />}
                      </span>
                    </button>
                  ) : (
                    <>
                      {cardContent}
                      {quantity > 0 && !option.zeroOption ? (
                        <span className="product-option-card__stepper">
                          <button
                            type="button"
                            aria-label={`Убрать ${option.name}`}
                            onClick={() => decrement(activeGroup, option)}
                          >
                            <Minus size={16} />
                          </button>
                          <span className="num" aria-live="polite">{quantity}</span>
                          <button
                            type="button"
                            aria-label={`Добавить ${option.name}`}
                            disabled={quantity >= Math.max(1, option.maxCount ?? 1)}
                            onClick={() => select(activeGroup, option)}
                          >
                            <Plus size={16} />
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="product-option-card__add"
                          aria-label={option.zeroOption ? `Выбрать ${option.name}` : `Добавить ${option.name}`}
                          disabled={!option.available}
                          onClick={() => select(activeGroup, option)}
                        >
                          {option.zeroOption && selected ? <Check size={18} /> : <Plus size={18} />}
                        </button>
                      )}
                    </>
                  )}
                </div>
              )
            })}
          </div>
          {activeGroup.required && groupCount(activeGroup) === 0 && (
            <p className="product-options__hint">Выберите вариант, чтобы продолжить</p>
          )}
        </div>
      )}

      <div className="product-options__groups scrollbar-none" role="group" aria-label="Группы добавок">
        {groups.map((group) => {
          const count = groupCount(group)
          const active = group.key === activeGroup?.key
          return (
            <button
              key={group.key}
              type="button"
              className={`product-options__group${active ? ' is-active' : ''}`}
              aria-pressed={active}
              aria-expanded={active}
              onClick={() => setActiveKey(active ? '' : group.key)}
            >
              <AppIcon name={group.iconKey} size={28} aria-hidden="true" />
              <span>{group.label}</span>
              {count > 0 && <span className="product-options__group-count">{count}</span>}
            </button>
          )
        })}
      </div>
    </section>
  )
}
