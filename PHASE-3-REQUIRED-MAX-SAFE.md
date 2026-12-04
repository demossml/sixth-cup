# PHASE 3 — обязательность и лимиты без нового APK

HEAD на входе: `7e34b0c` (PHASE 2).

## 3.1 Админка

Уже в PHASE 1: группа не сохраняется при `max < min` (400 «Минимум не может быть больше максимума»),
`single` принудительно даёт `max = 1`. Дополнительно в PHASE 3 ничего не понадобилось —
проверки там же, где правила: `categoryRulesOrThrow()` в `backend/src/modules/admin/routes.ts`.

## 3.2 Серверная валидация заказа

`backend/src/modules/orders/pricing.ts`:

- `allowedOptions()` рядом с опциями возвращает `sections` — лимиты секций из групп каталога
  (`categoryOptionRules` по галкам карточки): `groupKey → { maxSelect, minSelect }`;
- в цикле по добавкам добавлена проверка **разных** опций секции:

```ts
const section = sections.get(addonGroupKey)
if (section) {
  const picked = sectionPicks.get(addonGroupKey) ?? new Set<string>()
  if (!picked.has(id) && picked.size >= section.maxSelect) throw new ModifierError('modifier_limit', …)
  picked.add(id); sectionPicks.set(addonGroupKey, picked)
}
```

Это закрывает «сиропов не больше 2» для тех 40 карточек, где раньше `maxCount` опции ограничивал
только повтор одной и той же добавки. Повтор одной опции по-прежнему режется старым `maxCount`.

- Минимум **не блокирует** заказ: если выбрано меньше `min_select`, в расчёт добавляется
  предупреждение `group_min_not_met:<groupKey>`. Причина — текущий APK может не присылать выбор,
  и жёсткий отказ остановил бы продажи на точке. Это зафиксировано в контракте.

## 3.3 Выдача на кассу

- `required: true` у опций секции при `min_select >= 1` (PHASE 1);
- **новое в PHASE 3**: `additions.required` теперь `true`, если есть хотя бы одна обязательная секция.
  Раньше всегда `false`. Значение меняется только у карточек, где владелец выставил минимум;
  на проде у всех категорий `min_select = 0`, поэтому выдача не меняется.
- `configErrors` не расширялись (APK парсит `List<String>`, новые коды без релиза не вводим).

## 3.4 Документ для кассы

`docs/CASHIER-GROUP-RULES-CONTRACT.md`:

- таблица «что APK читает сейчас» (поля не менялись, меняется только их наполнение);
- таблица аддитивных ключей (`additionGroups`, `addonGroups`, admin `defaults`/`goods`);
- таблица серверных проверок: `max_select` — жёстко, `min_select` — предупреждение;
- что начнёт читать следующая версия APK и почему минимум пока не блокирует.

## 3.5 Проверки

| Проверка | Результат |
|---|---|
| backend `vitest run` | **1416 passed** (новый `group-rules-order-validation.test.ts`, 3 кейса) |
| admin `vitest run` | 388 passed |
| admin `tsc -b --noEmit` | ok |
| фикстуры контракта | без изменений в этом шаге (правки были в PHASE 1: только `+ additionGroups/addonGroups`) |

Тесты PHASE 3:

1. секция `max_select = 2`: две опции → цена `+80 ₽`, третья → `ModifierError('modifier_limit')`;
2. `min_select = 1` без выбора → цена не меняется, в `warnings` есть `group_min_not_met:<catId>`;
3. легаси-схема (`sprinkle`, без галок) не получает секционных ограничений — 2 опции проходят.

## 3.6 Что осталось

- Жёсткая блокировка минимума — после релиза APK, который читает `additionGroups` (условие готово).
- PHASE 4: молоко (форма `milk` не менялась) — проверить, что группа «Молоко» не попадает в `additions`.
- PHASE 5: домиграция схем без категорий (dev 185/186).
