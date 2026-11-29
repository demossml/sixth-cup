# P2 — онлайн-оплата предзаказа через ЮKassa (MVP)

Статус: реализовано, ждёт деплоя с ключами. ЮKassa — единственный внешний платёжный провайдер;
54-ФЗ и авто-refund в MVP не входят (см. § 8 «Открытые вопросы»).

## 1. As-is до изменений

| Что | Как было |
|---|---|
| Создание заказа | `POST /api/orders` (гостевой JWT) → черновик `draft` на 30 минут, сумма из серверного `quote` (`quoteToken`), QR `ord1.*` |
| Оплата | Только на кассе: APK делает SELL и вызывает `POST /api/devices/orders/:id/mark-paid` (сверка суммы и фискального номера) |
| Касса видит заказ | `GET /api/devices/orders/active` отдаёт `draft/accepted/cooking/ready` — то есть **неоплаченный черновик тоже**, и гость с оплатой на кассе это ожидаемое поведение |
| Статусы | `draft → accepted → cooking → ready`, дальше `paid` (после SELL) или `expired/rejected/cancelled` |
| Бонусы | `loyalty_reservations` на 90 с (`RESERVATION_TTL_SEC`), касса гасит резерв по `sc.ord` |
| Онлайн-оплаты | Не было ни в API, ни в БД, ни в PWA |

## 2. To-be: поток MVP

```
PWA: корзина ──«Оплатить онлайн»──▶ POST /api/orders            (draft + quote)
                                   ▶ POST /api/orders/:id/pay   (сумма серверная)
                                      └─▶ ЮKassa POST /v3/payments  (redirect + Idempotence-Key)
                                   ◀── { confirmationUrl }
     гость уходит на страницу ЮKassa (карта/СБП, данные карты PWA не видит)

ЮKassa ──payment.succeeded──▶ POST /api/payments/yookassa/webhook
                              └─ GET /v3/payments/{id}  ← источник истины (тело не доверяем)
                              └─ applyPaymentResult: draft → accepted + payment_status=paid

PWA: return_url /cart?order=<id> ──▶ GET /api/orders/:id
                                     └─ если payment_status=pending → сервер сам сверяет платёж
Касса: /api/devices/orders/active → заказ (accepted, оплачен) → готовит → SELL при выдаче
```

Ключевые решения:

- **Сумму считает сервер** (`quote_total` при бонусе, иначе `estimate_total`); клиентская сумма не участвует.
- **Webhook не подписан** ЮKassa, поэтому тело — только повод: статус/сумма/metadata читаются
  `GET /v3/payments/{id}` с нашими ключами. Подделать «оплату» нельзя.
- **Оплаченный заказ сразу принимается** (`draft → accepted`) — касса видит его в работе, ETA считается
  как обычно. Статус `paid` для кассы остаётся «оплачено при выдаче» и ставится APK после SELL.
- **Неоплаченный онлайн-черновик касса не видит** (`listActive` скрывает `draft` с `payment_method='online'`).
- **Идемпотентность**: `Idempotence-Key = ord-<orderId>-<attempt>` при создании, `payment_id` — PK в
  `preorder_payments`, переходы условные (`UPDATE … WHERE status=… / payment_status='pending'`).
- **Потерянный webhook**: `GET /api/orders/:id` сам сверяет платёж (троттлинг 5 с на заказ).
- **Бонусы**: до оплаты ничего не списывается; при создании платежа и после успешной оплаты резерв
  продлевается под TTL заказа (`extendReservation`), иначе резерв в 90 с «сгорал» бы во время оплаты.

## 3. Миграции (runtime, как в проекте)

```
preorder_payments(payment_id PK, order_id, status, amount, paid_amount,
                  confirmation_url, idempotence_key, raw, created_at, updated_at)
preorders + payment_method TEXT   -- 'cash' | 'online' | NULL (старые заказы)
preorders + payment_status TEXT   -- 'pending' | 'paid' | 'failed' | 'refund_needed'
preorders + payment_id    TEXT
```

`ensurePaymentTables()` вызывается в тех же местах, что `ensurePreorderTables()`; отдельный
SQL-файл миграции не нужен, данные не переписываются, старые БД догоняются `ALTER TABLE`.
Статусы платежа в `preorder_payments.status`: `pending`, `succeeded`, `succeeded_late`,
`canceled`, `mismatch`.

## 4. API

| Метод | Путь | Авторизация | Что делает |
|---|---|---|---|
| `POST` | `/api/orders/:id/pay` | гостевой JWT (свой заказ) | создаёт/переиспользует платёж, отдаёт `{confirmationUrl, paymentId, amountRub}`; лимит 20/мин на гостя; `503 payments_disabled` без ключей; заказ на 0 ₽ (всё покрыто бонусами) принимается без платежа |
| `POST` | `/api/payments/yookassa/webhook` | публичный | проверяет платёж в API ЮKassa и применяет результат; всегда `200` для чужих событий, `502` если ЮKassa недоступна (пусть ретраит) |
| `GET` | `/api/orders/:id` | гостевой JWT | отдаёт заказ + `paymentStatus` и по дороге сверяет «подвисший» платёж |
| `GET` | `/api/devices/orders/active` | касса | неоплаченные онлайн-черновики скрыты |
| `GET` | `/api/directory` | публичный | `onlinePayments: true` — PWA показывает кнопку только когда сервер умеет |

`OrderOut` дополнен полями `paymentMethod`, `paymentStatus`, `paidAt` (аддитивно, APK их игнорирует).

## 5. PWA

- Корзина: при `dir.onlinePayments` две кнопки — «Оплатить онлайн · N ₽» и «Оплатить на кассе»;
  без ключей ЮKassa поведение прежнее («Отправить в кофейню»).
- Оплата: заказ создаётся, затем `payPreorder()` → `window.location.assign(confirmationUrl)`.
- Возврат: `/cart?order=<id>&paid=1` открывает экран заказа (параметры из адреса убираются).
- Экран заказа: «Проверяем оплату…», «Оплачено онлайн · N ₽», «Оплата не прошла» (можно повторить),
  «Платёж требует уточнения» (ручной разбор), кнопка «Оплатить онлайн» для черновика.

## 6. Чеклист безопасности

- [x] `shopId`/`secret` только в env backend; в клиент не попадают (в PWA нет ни ключей, ни SDK).
- [x] Webhook без JWT, но с обязательной сверкой платежа через API — тело не является доказательством.
- [x] Необязательный allowlist `YOOKASSA_WEBHOOK_IPS` (CIDR) как дополнительный фильтр.
- [x] `Idempotence-Key` на создание платежа, `payment_id` — первичный ключ, повтор webhook безопасен.
- [x] Сумма сверяется с серверным `quote`; расхождение → `refund_needed`, заказ не принимается.
- [x] Лимит попыток оплаты на гостя (20/мин), тело webhook ограничено 64 КБ.
- [x] Ключи и ошибки провайдера не уходят гостю: наружу только `payments_disabled`/`payment_failed`.
- [ ] Ротация ключей и разделение тест/прод магазинов — на стороне эксплуатации.

## 7. Тесты

`backend/src/__tests__/yookassa-payment.test.ts` (11 сценариев, HTTP ЮKassa замокан):

- создание платежа: сумма из заказа, `Idempotence-Key`, `return_url`, `metadata.orderId`;
- повторное «Оплатить» переиспользует живой платёж (второго платежа нет);
- неоплаченный онлайн-черновик не виден кассе;
- `payment.succeeded` → заказ `accepted` + `payment_status=paid`, виден кассе, виден гостю;
- повтор webhook идемпотентен (статус не откатывается, запись платежа одна);
- телу webhook не доверяем (в API `pending` → заказ не оплачен);
- сумма ≠ заказ → `refund_needed`, заказ остаётся черновиком;
- `payment.canceled` → `payment_status=failed`;
- неизвестный платёж игнорируется;
- потерянный webhook закрывается сверкой в `GET /api/orders/:id`;
- без ключей `/pay` → `503 payments_disabled`.

Попутно исправлен баг кассового списка: `GET /api/devices/orders/active` выбирал из БД не все
колонки, из-за чего `promoteIfDue` не находил `accepted_at` и переводил «принят» в «готовится»
сразу же. Теперь колонки выбираются целиком, и оплаченный заказ честно висит в `accepted`.

## 8. Открытые вопросы

1. **54-ФЗ / фискализация.** В MVP один фискальный чек — на кассе при выдаче (SELL), как и раньше;
   онлайн-платёж фискализируется только если у магазина ЮKassa подключена облачная касса.
   Нужно продуктовое решение: включать облачную фискализацию (тогда чек придёт дважды — облачный
   и кассовый) или оставить один чек при выдаче. Рекомендация MVP: один чек при выдаче, для этого
   в ЮKassa не включаем чеки, а `description` платежа — просто «Заказ N».
2. **Возвраты.** Сейчас авто-refund нет: `payment_status='refund_needed'` + `console.warn` — ручной
   разбор в личном кабинете ЮKassa. Кандидаты: авто-refund при `paid_after_close` (оплата после
   истечения/отмены) и при `amount_mismatch`.
3. **TTL брони бонусов.** Резерв продлевается под срок заказа при создании платежа и после оплаты.
   Нужно решить, продлевать ли резерв на всё окно оплаты (сейчас — до `expires_at` заказа + 5 мин).
4. **Рекуррентные платежи, сохранение карт, СБП-виджеты** — вне MVP.
5. **Частичные оплаты/чаевые** — вне MVP; сумма всегда равна серверному итогу заказа.
6. **Касса и онлайн-оплата.** При выдаче онлайн-оплаченного заказа APK по-прежнему делает SELL +
   `mark-paid`; `mark-paid` для такого заказа идемпотентен (сумма та же, `payment_status` уже `paid`).
   Если касса начнёт присылать `amountRub` ≠ сумме заказа, ответ будет `amount_mismatch` — это
   ожидаемо и требует ручного разбора.

## 9. Что проверить руками после деплоя

1. `curl -s https://admin.67coffee.ru/api/directory | jq .onlinePayments` → `true` (ключи заданы).
2. В PWA: корзина → «Оплатить онлайн» → страница ЮKassa (тестовый магазин — тестовой картой) → возврат
   на `/cart?order=…` → «Оплачено онлайн», статус «Принят».
3. Касса (или `curl` с device-токеном): `GET /api/devices/orders/active` — оплаченный заказ есть,
   неоплаченный онлайн-черновик отсутствует.
4. ЮKassa ЛК → платежи: статус `succeeded`, в `metadata` есть `orderId`.
5. Отмена на странице ЮKassa → в PWA «Оплата не прошла», заказ остаётся черновиком и не виден кассе.
6. Без ключей ЮKassa: кнопки «Оплатить онлайн» нет, прежний флоу «Отправить в кофейню» работает.
