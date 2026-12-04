# PHASE 2 — запись схем объёмов и добавок отключена

HEAD после PHASE 1: `4afa8a4`

## Правило

`backend/src/modules/admin/routes.ts`:

```ts
function legacySchemeWriteBlocked(): boolean {
  return process.env.NODE_ENV === 'production'
}
function assertLegacySchemeWritable(): void {
  if (!legacySchemeWriteBlocked()) return
  throw bad('Схемы объёмов и добавок отключены. Объёмы задаются размерами в карточке товара, допы — галками групп каталога.', 410)
}
```

| Эндпоинт | Production | Dev/Test (фикстуры легаси) |
|---|---|---|
| `POST /volume-schemes` | **410** | разрешено |
| `DELETE /volume-schemes/:id` | **410** | разрешено |
| `POST /modifier-schemes` | **410** | разрешено |
| `DELETE /modifier-schemes/:id` | **410** | разрешено |
| `GET /volume-schemes`, `GET /modifier-schemes` | 200 (только чтение/отладка) | 200 |
| `POST /milk-schemes`, `POST /choice-schemes` | без изменений | без изменений |

Почему по `NODE_ENV`: runtime fallback для уже существующих товаров должен остаться рабочим,
а тесты легаси-пути (`addon-single-entry`, `addons-e2e`, `product-configuration-proxy`) создают схемы
через API. На проде `NODE_ENV=production` → запись закрыта, чтение открыто.

## Тесты

`backend/src/__tests__/legacy-scheme-write-guard.test.ts` (4 кейса):
- POST/DELETE `volume-schemes` → 410, GET → 200;
- POST/DELETE `modifier-schemes` → 410, GET → 200;
- молоко и обязательный выбор **не** блокируются;
- в dev запись схем разрешена (иначе не собрать фикстуры).

Полный прогон backend: **1398 тестов** — зелёные.

## Не трогали

`milk-schemes`, `choice-schemes`, runtime чтение схем, контракты devices, loyalty, poll, фискализация.
