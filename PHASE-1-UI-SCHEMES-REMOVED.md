# PHASE 1 — схемы объёмов и добавок убраны из админки

HEAD: `f1679f4`

## Сделано

| Файл | Изменение |
|---|---|
| `frontend-admin/src/layout/Shell.tsx` | удалены пункты «Схемы объёмов» и «Схемы добавок» из навигации (и их заголовки). Остались «Схемы молока» и «Обязательный выбор» |
| `frontend-admin/src/App.tsx` | удалены Route `volume-schemes` / `addon-schemes` и lazy-импорты |
| `frontend-admin/src/pages/Menu.tsx` | новый subtitle: допы — галки групп в карточке, объёмы — размеры, молоко — отдельный раздел |
| `frontend-admin/src/pages/MenuProducts.tsx` | удалён блок «Легаси: схема объёмов» (Select `volumeSchemeId` + цены объёмов из схемы) и «Легаси: назначить готовую схему добавок» (Select `modifierSchemeId`) |
| сохранение карточки | поля `modifierSchemeId` / `volumeSchemeId` больше **не отправляются** (omit) — сервер не трогает колонки, массового обнуления при обычном Save нет |
| `MenuGroups.tsx` | поправлен комментарий (схемы больше не «отдельные разделы») |

Файлы страниц `VolumeSchemes.tsx` / `AddonSchemes.tsx` физически оставлены, но больше нигде не импортируются (мёртвый код до PHASE-DROP; удаление зафиксировано в FINAL).

## Проверки

- `npx tsc --noEmit` — ок;
- `vitest` admin — **388 passed**;
- `vite build` — ок;
- grep: в навигации нет «Схемы объёмов» / «Схемы добавок»;
- grep `MenuProducts.tsx`: `Легаси: схема объёмов` / `Легаси: назначить готовую схему добавок` — **0 вхождений**;
- payload: в `MenuProducts.tsx` больше нет `modifierSchemeId:` / `volumeSchemeId:` в теле сохранения.

## Что не трогали

`milk-schemes` и `choice-schemes` (UI и API), runtime fallback схем объёмов/добавок для старых карточек,
loyalty, poll, фискализация, контракты devices.
