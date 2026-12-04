/**
 * Черновик схемы молока и его клиентская валидация.
 * Те же правила проверяет сервер (`milkScheme.ts` в backend) — здесь, чтобы ошибка
 * появлялась до сохранения и рядом с полями.
 */
import type { MilkScheme } from '../api/types'

export type MilkDraftVariant = {
  id?: number
  productId: number | null
  label: string
  isDefault: boolean
  isFree: boolean
  sendToReceipt: boolean
  sortOrder: number
  active: boolean
}

export type MilkDraft = {
  id?: number
  name: string
  active: boolean
  /** Обязателен ли выбор молока; undefined = как было (по умолчанию да). */
  required?: boolean
  variants: MilkDraftVariant[]
}

export const milkDraftFrom = (s?: MilkScheme): MilkDraft => s
  ? {
      id: s.id,
      name: s.name,
      active: s.active,
      required: s.required !== false,
      variants: s.variants.map((v) => ({
        id: v.id,
        productId: v.productId,
        label: v.label,
        isDefault: v.isDefault,
        isFree: v.isFree,
        sendToReceipt: v.sendToReceipt,
        sortOrder: v.sortOrder,
        active: v.active,
      })),
    }
  : {
      name: '',
      active: true,
      required: true,
      variants: [
        { productId: null, label: 'Обычное молоко', isDefault: true, isFree: true, sendToReceipt: false, sortOrder: 0, active: true },
        { productId: null, label: 'Кокосовое молоко', isDefault: false, isFree: false, sendToReceipt: true, sortOrder: 1, active: true },
      ],
    }

/** null — можно сохранять; строка — что именно не так. */
export function milkDraftError(d: MilkDraft, nameOf: (id: number | null) => string | undefined): string | null {
  if (!d.name.trim()) return 'Укажите название схемы'
  if (!d.variants.length) return 'Добавьте хотя бы один вариант молока'
  if (d.variants.filter((v) => v.isDefault && v.active).length > 1) return 'Вариант по умолчанию может быть только один'
  for (const v of d.variants) {
    if (!v.label.trim()) return 'У каждого варианта должно быть название'
    if (v.isFree && v.sendToReceipt) return `«${v.label}»: бесплатный вариант не может уходить в чек`
    if (v.sendToReceipt && v.productId == null) return `«${v.label}»: выберите товар Эвотор для платного варианта`
    if (v.productId != null && !nameOf(v.productId)) return `«${v.label}»: товар не найден`
  }
  const used = d.variants.filter((v) => v.productId != null).map((v) => v.productId!)
  if (new Set(used).size !== used.length) return 'Один товар не может быть привязан к двум вариантам'
  return null
}

const MILK_STOP = new Set(['молоко', 'молочко', 'milk'])
const norm = (s: string) => String(s ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim()
const stems = (s: string) => norm(s).split(' ').filter((t) => t.length >= 3 && !MILK_STOP.has(t)).map((t) => t.slice(0, 4))

/** Та же сверка, что на сервере (`milkLabelMatches`): название варианта и товара про одно молоко. */
export function milkLabelMatches(label: string, productName: string): boolean {
  const a = stems(label)
  const b = stems(productName)
  if (!a.length || !b.length) return true
  return a.some((x) => b.includes(x))
}

/** Предупреждения (не блокируют сохранение): платный вариант привязан к товару с другим названием. */
export function milkDraftWarnings(d: MilkDraft, nameOf: (id: number | null) => string | undefined): string[] {
  const out: string[] = []
  for (const v of d.variants) {
    if (!v.active || !v.sendToReceipt || v.productId == null) continue
    const name = nameOf(v.productId)
    if (name && !milkLabelMatches(v.label, name)) out.push(`«${v.label}» привязан к товару «${name}» — проверьте, тот ли это товар`)
  }
  return out
}
