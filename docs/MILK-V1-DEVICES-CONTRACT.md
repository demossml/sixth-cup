# Молоко на кассе — контракт V1 (для агента APK)

Основание: снимки из [PHASE-0-MILK-V1-BASELINE.md](./PHASE-0-MILK-V1-BASELINE.md) и код после серии
PHASE 1–3. Маршруты не менялись: `GET /api/devices/products/:id/configuration?storeUuid=…`,
плоская копия — `GET /api/devices/catalog`.

## 1. Форма блоков (не сужается)

`configuration`:

```json
"milk": {
  "required": true,
  "byProductId": {
    "4": { "schemeId": 1, "options": [
      { "id": 7, "productId": null, "label": "Обычное молоко", "evotorUuid": null,
        "isDefault": true, "isFree": true, "sendToReceipt": false, "sortOrder": 0,
        "available": true, "notReadyReason": null }
    ] }
  }
}
```

- `milk: null` — схемы у карточки нет (блок не рисуем).
- `milk.required` — **новое значение, старый тип**: `true` — обязательный выбор, `false` — молоко
  опционально (платное молоко у американо). Поле было и раньше, изменилась только наполняемость.
- Вариант: `id, productId, label, evotorUuid, isDefault, isFree, sendToReceipt, sortOrder, available, notReadyReason`.
  Ключи не переименовывались; цены по-прежнему нет — она берётся из товара (`productId` → `product.price`).

`catalog` (плоско, для старых сборок): `products[].milk` — массив вариантов с теми же полями;
`products[].config.milk = { schemeId, selectionRequired, options }`.

## 2. Сценарий «капучино» (было и осталось)

- `milk.required: true`;
- первый вариант — бесплатная база: `isFree:true`, `isDefault:true`, `sendToReceipt:false`,
  `productId:null` (в чек не идёт, uuid не нужен);
- альтернативы — `isFree:false`, `sendToReceipt:true`, `productId` на товар Эвотор, `available`
  зависит от uuid точки;
- в `additions` молочных позиций нет.

## 3. Сценарий «американо» (V1, после настройки владельцем)

- `milk != null`, `milk.required: false` — можно продать чёрный американо, не выбирая молоко;
- все варианты платные: `isFree:false`, `sendToReceipt:true`, `productId` на товар с ценой > 0
  (например «Молоко» 30 ₽ — по умолчанию), `isDefault:true` у одного из них;
- галка группы «Молоко» с карточки снята, поэтому в `additions` молока нет;
- `configErrors: []` на точке, где у товаров-молока есть uuid.

Пока владелец не выполнил шаги (PHASE 2, п. 2.3), американо, как и раньше, отдаёт `milk: null`,
а молоко приходит платными добавками группы — **старый путь жив**.

## 4. Что делать APK

1. `milk != null` → рисовать блок молока; `required:false` → разрешать продолжить без выбора.
2. Выбранный платный вариант (`sendToReceipt:true`) → отдельная позиция в чек по цене товара.
3. `isFree:true` → не пробивать, uuid не требовать.
4. Ничего не менять в разборе `additions` / `toppings` — молока там больше не будет, но структура прежняя.

## 5. Признаки проблем (диагностика)

| Симптом | Причина | Что смотреть |
|---|---|---|
| `milk: null` у напитка с молоком в схеме | у SKU не назначена схема | `products.milk_scheme_id` |
| вариант `available:false` | у товара нет `product_store_links.evotor_uuid` на этой точке | `configErrors` содержит `links` |
| молоко и в `milk`, и в `additions` | историческая галка группы «Молоко» | карточка → «Допы» (админка покажет предупреждение) |
| в `milk` два «кокоса» с разными товарами | данные схемы | админка «Молоко»: колонка «Названия» + `GET /milk-schemes/audit` |

## 6. Проверка перед релизом APK

```bash
curl -s "https://app.67coffee.ru/api/devices/products/1/configuration?storeUuid=<storeUuid>"
curl -s "https://app.67coffee.ru/api/devices/products/4/configuration?storeUuid=<storeUuid>"
curl -s "https://app.67coffee.ru/api/devices/catalog?storeUuid=<storeUuid>"
```

Ожидаемо: американо — `milk` либо `null` (до настройки), либо непустой с `required:false`;
капучино — `required:true` и бесплатный дефолт; в `additions` молока нет ни там, ни там.
