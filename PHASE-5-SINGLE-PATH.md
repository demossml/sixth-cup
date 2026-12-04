# PHASE 5 — один путь: допы из групп каталога, объёмы из SKU

HEAD на входе: `55d79f7` (PHASE 4).

## 5.1 Документ канона

Создан `docs/ADMIN-CATALOG-MODEL.md`: группы, приоритет допов (категории → старые addon-связи → легаси-схема),
приоритет объёмов (SKU → volume_scheme), молоко и choice, список легаси, который runtime читает, но UI не пишет.

Создан `docs/PLAN-DROP-SCHEME-TABLES.md` — план удаления таблиц **без исполнения** (PHASE-DROP запрещён).

## 5.2 Кодовая чистка

| Файл | Что сделано |
|---|---|
| `frontend-admin/src/pages/VolumeSchemes.tsx` | удалён (не было ни одного импорта) |
| `frontend-admin/src/pages/AddonSchemes.tsx` | удалён (не было ни одного импорта) |
| `frontend-admin/src/pages/MenuProducts.tsx` | убраны остатки схемы объёмов: запрос `/volume-schemes`, проп `volumeSchemes`, состояние `volumePrices`, `activeVolumeScheme`, `volumeSchemeItems`, поле `volumePrices` в payload create/group; импорт типа `VolumeScheme` |
| `backend/src/modules/catalog/guestMenuConfig.ts` | комментарий у фолбэка: объёмы из размеров, схема — только для карточек без SKU |

Проверка: `grep -rn "VolumeSchemes\|AddonSchemes\|volumePrices\|volumeScheme" frontend-admin/src` — совпадений нет;
`grep -rn "Легаси" frontend-admin/src` — пусто.

Сохранение карточки теперь не отправляет ни `volumeSchemeId`, ни `modifierSchemeId`, ни `volumePrices`:
сервер применяет колонки только при явной передаче (`CASE WHEN ?=1 THEN ? ELSE … END`,
`saveProductVolumePrices` при `undefined` не трогает строки).

## 5.3 Прогоны

| Проверка | Результат |
|---|---|
| backend `vitest run` | 1402 passed |
| admin `vitest run` | 388 passed |
| admin `tsc -b --noEmit` | ok |
| admin `npm run build` | ok (3.79 s, только предупреждение про размер чанков) |

## 5.4 Что осталось осознанно

- Легаси-чтение схем в runtime (шаги 2–3 приоритета допов, фолбэк объёмов) — пока есть данные.
- `assertLegacySchemeWritable` блокирует запись в production; в dev схемы можно создать — нужно для тестов и фикстур.
- `groupNameForKey` остался только в синхронизации папок Эвотра (не влияет на допы).
