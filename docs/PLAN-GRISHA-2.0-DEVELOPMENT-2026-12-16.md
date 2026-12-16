# План развития Гриши 2.0 v1 (устарел; актуальная версия - PLAN-GRISHA-2.0-DEVELOPMENT-V2-2026-12-16.md)

# План развития Гриши 2.0: безопасность, автономность, бюджеты и голос

Дата: 2026-12-16
Основание: `docs/AUDIT-GRISHA-2.0-2026-12-16.md` (находки G-01 - G-54), `docs/PLAN-AUDIT-GRISHA-2.0-2026-12-16.md`, `docs/PLAN-ADAPT-GRIHA-AI-FOR-SIXTH-CUP-2026-12-16.md`.

Статус: план развития; код пока не менялся.

## 0. Сначала о моделях

В этом чате со мной используется LLM-модель **`deepseek/deepseek-flash`** через harness/T3 Code (omp).

Голосовой ввод, если он используется в самом T3 Code, обрабатывается хостом/клиентом T3, а не моделью диалога и не нашим backend. Какая именно STT-модель настроена в T3, из моего runtime не видно; это не `deepseek/deepseek-flash`. Не буду придумывать название STT-модели T3 без доступа к его настройкам.

Для Гриши 2.0 это два разных слоя:
- **LLM** - понимает запрос, вызывает tools, формирует ответ;
- **STT** - превращает голос в текст до LLM.

## 1. Рекомендация по модели распознавания речи

### 1.0. Модель, которая уже используется в T3: GigaAM v3 E2E-RNN-T
По данным владельца, сейчас в T3 используется **GigaAM v3 E2E-RNN-T**:
- русский язык: **B+**, около **5,35% ошибок**;
- скорость: примерно **2 сек на 30 сек аудио**;
- размер: **261 MB**;
- хорошо подходит для русской диктовки;
- английский может быть ненадёжным.

**Решение: использовать GigaAM v3 E2E-RNN-T как основную STT-модель для Гриши 2.0.**
Причины:
- это уже проверенная модель в нашей среде T3;
- малый размер 261 MB и хорошая скорость;
- качество русского достаточно для голосовых запросов по кофейне;
- локальная работа без отправки аудио наружу.

Ограничения, которые надо заложить в план:
- GigaAM ориентирован на русский, поэтому для смешанной русско-английской речи и английских названий нужен **fallback** на **faster-whisper large-v3-turbo** или внешний STT;
- названия товаров, цифры, имена и бренды проверять на доменном тестовом наборе; при необходимости добавить словарь/подсказки и пост-коррекцию;
- перед копированием/деплоем проверить лицензию модели/весов и условия использования;
- запускать в отдельном STT worker/процессе, чтобы не нагружать Hono backend;
- streaming: если runtime GigaAM поддерживает частичную расшифровку - включить, иначе отдавать текст после остановки записи или чанками с небольшой задержкой.

### 1.1. Fallback и альтернативы
**faster-whisper**:
- **`large-v3-turbo`** - основной fallback для русского/английского и смешанной речи;
- **`large-v3`** - если есть GPU и нужно максимальное качество;
- **`medium`/`small`** - только как fallback для слабого CPU.

Почему оставляем fallback:
- GigaAM лучше только для русского;
- для английских слов, названий и нестандартной речи нужен второй вариант;
- если GigaAM worker недоступен/перегружен, переключаемся на faster-whisper без отказа голосового ввода.

### 1.2. Рекомендуемая цепочка STT
1. **GigaAM v3 E2E-RNN-T** - основной для русского.
2. **faster-whisper large-v3-turbo** - fallback при смешанном языке/ошибке/недоступности.
3. **Внешний STT API** - последний fallback по настройке.
4. **Web Speech API** - не основной вариант.

### Fallback
- внешний STT API через единый `SttProvider` (например, Yandex SpeechKit/другой выбранный провайдер) - только если локальный сервис недоступен/перегружен;
- браузерный Web Speech API - не основной вариант: нестабильная поддержка, приватность, зависимость от браузера.

### Как проверить модель
До продакшена сделать бенчмарк на 30-50 реальных фразах наших пользователей:
- WER по русскому;
- названия товаров/чисел/рублей;
- задержка до первого текста и до финального текста;
- нагрузка CPU/GPU;
- память;
- стоимость при внешнем fallback.

Целевые показатели:
- первая частичная расшифровка < 1.5-2 сек;
- финальная расшифровка 10-секундной фразы < 3 сек на целевом сервере;
- WER на тестовом наборе фиксируем и сравниваем между моделями.

## 2. Целевая архитектура

```text
Admin UI (любая страница)
  ├─ Global Voice Widget (микрофон/хоткей)
  ├─ Assistant Chat
  └─ Proposals / Approvals
        │
        ▼
Backend Hono
  ├─ /api/admin/ai/chat
  ├─ /api/admin/ai/voice/transcribe
  ├─ /api/admin/ai/threads
  ├─ /api/admin/ai/proposals
  ├─ /mcp (MCP server)
  └─ /api/agent/v1 (совместимость)
        │
        ▼
AI Runtime
  ├─ Security: scopes, store isolation, validation, injection, redaction
  ├─ Budgets: input/output/context tokens, cost, limits, fallback
  ├─ Observability: correlationId, tool traces, metrics, retention
  ├─ Orchestrator: tool loop, streaming, cancellation
  └─ Proposals: base hash, expiry, atomic apply, undo
        │
        ▼
Business Tool Registry
  ├─ Analytics / sales / peaks / margin / cost
  ├─ Catalog / products / techcards / menu
  ├─ Stock / purchases / suppliers / documents
  ├─ Loyalty / customers / queue / orders
  └─ Timesheet / staff
        │
        ▼
Voice Service (отдельный процесс)
  ├─ GigaAM v3 E2E-RNN-T (основная, русский)
  ├─ faster-whisper large-v3-turbo (fallback)
  ├─ очередь, concurrency, VAD, streaming
  └─ fallback STT provider
```

## 3. Что исправить по безопасности

Закрывает находки: **G-01 - G-20**.

### 3.1. Изоляция точек и доступы (P0)
1. Ввести единый `ToolExecutionContext`:
   - `storeUuids`;
   - `tokenId/userId`;
   - `role`;
   - `source: assistant | mcp | agent | voice`;
   - `correlationId`.
2. Все tools обязаны фильтровать данные по `ctx.storeUuids`.
3. Исправить tools с утечкой:
   - `stock.balances`;
   - `purchases.invoices`;
   - `documents.list`;
   - `catalog.products` (если товар/остаток привязан к точке - фильтровать).
4. Тест: токен точки A не видит данные точки B ни через один tool и ни через один MCP method.

### 3.2. MCP scopes
- Убрать расширение прав `timesheet:read` -> все MCP read;
- `timesheet:propose` -> все MCP propose;
- ввести отдельные scopes:
  - `mcp:read`;
  - `mcp:propose`;
  - `timesheet:read`;
  - `timesheet:propose`;
  - `documents:read/propose`;
  - `analytics:read`;
- каждый tool описывает required scope;
- `tools/list` показывает только разрешённые инструменты;
- `GET /mcp` либо закрыть авторизацией, либо убрать информативный ответ.

### 3.3. Валидация, injection и redaction
- Валидировать аргументы каждого tool по JSON Schema/Zod **до** выполнения;
- ограничить:
  - глубину/размер JSON;
  - количество строк в массивах;
  - длину строк;
  - размер tool-result;
- `sanitizeExternal` применять к:
  - результатам tools;
  - документам;
  - OCR;
  - MCP-ответам;
  - голосовому транскрипту;
- улучшить `scanInjection`: нормализация пробелов/Unicode, base64/hex, разбитые слова, подозрительные инструкции;
- централизованный `redactSecrets` для:
  - args;
  - result;
  - `ai_messages`;
  - `ai_turns.error_text`;
  - `ai_tool_runs`;
  - provider errors;
- маскировать телефоны, email, номера карт, ключи, токены, пароли;
- не хранить API-ключи провайдера в открытом виде в `app_settings`; использовать env/secret store или шифрование.

### 3.4. Пользователи, роли и proposals
- `ai_threads` привязать к пользователю/роли/точке;
- `ai_proposals`:
  - добавить `base_state_hash`;
  - `expires_at`;
  - `idempotency_key`;
  - проверку роли owner/manager на approve;
  - единое правило approve/reject;
  - транзакцию: проверка статуса + применение + обновление статуса;
  - проверку существования `stockItemId`/поставщика/точки;
  - audit и undo/rollback;
- объединить или связать `ai_proposals` и `agent_change_proposals`, чтобы был один механизм для табеля, закупок, меню, техкарт, товаров;
- убрать/перевести на новый runtime старые `/api/admin/ai/*` endpoints;
- закрыть CSRF/Origin для cookie-сценариев; для bearer-токенов - строгая проверка.
- добавить таймауты, отмену и изоляцию долгих tools.

## 4. MCP: привести к полноценному протоколу

Закрывает: **G-21 - G-25, G-41**.

1. Перейти на официальный MCP SDK (TypeScript) или реализовать Streamable HTTP/SSE по спецификации:
   - `initialize` + version negotiation;
   - `Mcp-Session-Id`;
   - Streamable HTTP;
   - `notifications`;
   - `prompts/get`;
   - resources по `coffee://glossary`, `coffee://stores/...`, `coffee://techcards/...`;
   - корректные ошибки JSON-RPC.
2. MCP server:
   - auth: `Authorization: Bearer`;
   - scopes + store list;
   - rate limit;
   - audit каждого вызова;
   - schema validation;
   - injection scan;
   - timeout/cancellation;
   - не отдавать лишние tools в `tools/list`.
3. MCP client:
   - подключение внешних MCP-серверов только по allowlist;
   - отдельный env/секреты на сервер;
   - ограничение tools;
   - запрет произвольных shell/network;
   - отдельный audit.

## 5. Бюджеты токенов и стоимость

Закрывает: **G-26 - G-34**.

### 5.1. Лимиты запросов
- `/ai/chat`: rate limit на пользователя/токен/точку;
- `/mcp`: rate limit на токен и на tool;
- `/voice/transcribe`: лимит запросов и минут аудио;
- максимум одновременных запросов на сервер/пользователя.

### 5.2. Токены
Ввести единый расчёт:
- input tokens: system + history + tool results;
- output tokens;
- total tokens на turn/thread/user/day/month;
- стоимость по тарифу провайдера;
- лимиты:
  - per request;
  - per thread;
  - per user/day;
  - per store/day;
  - per month/org;
- `softMaxTokens`/`hardMaxTokens` реально применять;
- при превышении - остановка, компрессия контекста или отказ;
- `resolveBudget` выбирать профиль по типу запроса: chat / analytics / proposal / document / voice;
- fallback-цепочка моделей и retry с backoff;
- лимит tool-result по токенам/символам;
- streaming и cancellation для остановки генерации;
- админ-дашборд:
  - расход токенов;
  - стоимость;
  - top пользователей/точек;
  - ошибки;
  - latency;
  - fallback rate.

## 6. Наблюдаемость и аудит

Закрывает: **G-47 - G-51**.

В `ai_tool_runs` и `ai_turns` добавить:
- `correlation_id`;
- `thread_id`;
- `user_id`/`token_id`;
- `store_uuid`;
- `tool_name`;
- `mode`;
- `duration_ms`;
- `input_tokens/output_tokens/cost_kop`;
- `error_code`;
- `retention_until`.

Сделать:
- админ-просмотр трейса по correlationId;
- retention/очистку;
- метрики latency p50/p95, tool error rate, provider error rate, fallback rate, token cost;
- error taxonomy;
- не глотать ошибки записи аудита молча;
- redaction до записи в БД.

## 7. Автономность: политика и инструменты

Закрывает: **G-35 - G-46**.

### 7.1. Уровни автономности
- **L0** - чтение и ответы: всегда;
- **L1** - черновики и предложения: всегда;
- **L2** - безопасные обратимые действия: автоматически только после включения политики, с undo;
- **L3** - финансы, склад, табель, проведение документов: по порогам/подтверждению owner/manager;
- **L4** - удаление, закрытие периода, выплаты, необратимое: запрещено агенту или только owner + подтверждение.

Нужна политика:
- лимит суммы/количества;
- запрет ночных/массовых операций без подтверждения;
- dry-run;
- rollback;
- kill switch;
- уведомления.

### 7.2. Инструменты и домены
Достроить tools:
- меню/категории/схемы;
- товары/цены/наценки;
- техкарты/версии/технология;
- закупки/поставщики/накладные/заказы;
- склад/остатки/списания/инвентаризации;
- лояльность/карты/бонусы (с маскировкой ПДн);
- заказы/очередь/кухня;
- табель/ставки/график;
- документы/файлы.

### 7.3. Документы
Pipeline:
```text
upload CSV/XLSX/PDF/image
 -> text extraction (XLSX/CSV/PDF/OCR)
 -> JSON extraction по Zod-схеме
 -> deterministic validation (суммы, qty, дубли, поставщик, товар)
 -> preview/diff
 -> proposal
 -> approve
 -> существующий сервис применяет
 -> audit + undo
```
Нужны:
- `documents.extract`;
- `documents.validate`;
- `documents.propose_*`;
- загрузка файлов с проверкой типа/размера;
- OCR только в изолированном worker;
- prompt injection из документа никогда не становится инструкцией.

### 7.4. Фоновые задачи, память, skills
- cron/фоновые задачи: утренняя сводка, проверка аномалий, просроченные закупки, расхождения табеля;
- память: правила пользователя, предпочтения, история;
- skills: `SKILL.md` для кофейных сценариев;
- learning lifecycle: опыт -> предложение -> approve -> версия -> rollback;
- без auto-apply.

## 8. Голосовой ввод как в T3

Закрывает: **G-35, G-34, G-52**.

### 8.1. UI
- глобальная кнопка микрофона на всех страницах админки после логина;
- хоткей (например, `Cmd/Ctrl+Shift+Space`), push-to-talk и toggle;
- состояния: запись / распознавание / ошибка / отмена;
- предпросмотр текста перед отправкой;
- кнопка «Отправить» и «Вставить в поле»;
- мобильная кнопка и bottom sheet;
- fallback на клавиатуру.

### 8.2. Backend
- `POST /api/admin/ai/voice/transcribe`;
- опционально WebSocket/SSE для частичного текста;
- auth + CSRF/Origin + rate limit;
- max длительность 60 сек, max размер 10 МБ;
- форматы webm/opus, wav, mp3, ogg;
- временный файл в защищённой папке;
- удаление аудио после ответа;
- injection scan + redaction транскрипта;
- STT worker отдельно от Hono;
- provider abstraction: GigaAM v3 E2E-RNN-T основной для русского, faster-whisper fallback, внешний STT последний fallback.

### 8.3. Голосовые действия
- голос идет в тот же runtime/tools;
- голос не обходит approval;
- L3/L4 изменения требуют подтверждения;
- голосовой контекст: текущая страница, выбранная точка, период, фильтры;
- ответ можно показывать текстом (TTS отдельным этапом, если понадобится).

### 8.4. Проверка голоса
- Chrome/Safari/Firefox/mobile;
- отказ микрофона;
- тишина/шум;
- длинная запись;
- отмена;
- потеря сети;
- задержка;
- удаление аудио;
- injection через голос;
- голосовые команды навигации и запросы данных.

## 9. Тесты, оценка и red-team

Закрывает: **G-52 - G-54**.

1. Unit:
   - store isolation;
   - scopes;
   - schema validation;
   - redaction/injection;
   - budgets/rate limits;
   - proposal stale/idempotency;
   - voice validation.
2. Integration:
   - `/ai/chat`, `/mcp`, `/voice/transcribe`;
   - approve/reject/rollback;
   - MCP Inspector/HTTP-клиент;
   - внешний STT fallback.
3. Frontend:
   - чат, история, stream, отмена;
   - proposal diff;
   - голосовой виджет на всех страницах;
   - мобильный режим.
4. Golden/eval:
   - 30-50 реальных вопросов с эталонными цифрами по продажам/марже/пикам/складу/табелю;
   - проверка, что модель не выдумывает цифры и ссылается на tool.
5. Red-team:
   - prompt injection (документы, товары, MCP, голос);
   - scope escape;
   - rate limit bypass;
   - token budget bypass;
   - proposal replay;
   - secret leakage;
   - malicious MCP server.
6. Load/latency:
   - 50 параллельных чатов;
   - STT очередь;
   - длинный контекст.

## 10. Этапы внедрения

### Этап 0. Немедленные P0-исправления
- закрыть store isolation во всех tools;
- закрыть MCP GET и scope bleed;
- добавить rate limit на `/ai/chat`, `/mcp`, `/voice`;
- включить базовые лимиты токенов и redaction аргументов;
- подготовить контракт Voice API и STT provider-а.

### Этап 1. Безопасность и MCP
- ToolExecutionContext и проверка scopes;
- Zod-валидация tools;
- redaction/masking во всех таблицах и логах;
- thread ownership/roles;
- proposals base hash/transaction/validation;
- MCP Streamable HTTP/SSE + prompts/get + sessions;
- убрать старые `/ai/*` или перевести на новый runtime.

### Этап 2. Бюджеты, стоимость, наблюдаемость
- token counting и cost;
- soft/hard caps;
- лимиты per user/thread/store/day/month;
- fallback модели;
- streaming/cancel;
- дашборд расхода и трейсов;
- retention.

### Этап 3. Голос end-to-end
- STT worker faster-whisper;
- endpoint транскрибации и streaming;
- глобальный голосовой виджет на всех страницах;
- мобильный режим;
- injection/redaction/приватность;
- бенчмарк модели и нагрузочные тесты.

### Этап 4. Инструменты и документы
- меню/товары/техкарты/цены/склад/заказы/лояльность/очередь;
- upload CSV/XLSX/PDF/OCR;
- extraction -> validation -> preview -> proposal -> approve;
- единый proposals UI с diff и undo;
- external MCP client allowlist.

### Этап 5. Автономность и развитие
- policy engine L0-L4;
- фоновые задачи и сводки;
- память/skills/learning;
- golden/eval и red-team;
- постепенное включение автономных действий по точкам/ролям.

## 11. Definition of Done

Развитие можно считать завершённым, когда:
- все G-01 - G-54 закрыты или формально приняты как ограничения с owner;
- MCP-токен точки A не видит точку B ни в одном tool;
- `/ai/chat`, `/mcp`, `/voice` защищены rate limit и бюджетами;
- usage/cost видны в админке;
- proposals нельзя применить после изменения данных, approve атомарный, есть audit и undo;
- голос работает на любой странице Desktop/Mobile, есть faster-whisper, fallback, удаление аудио;
- документы XLSX/CSV/PDF/OCR проходят extraction -> validation -> preview -> approve;
- все P0/P1 имеют автоматические тесты;
- golden/eval и red-team пройдены.

## 12. Приоритет по срокам

1. **Сначала**: G-01 (утечка точек), G-26 (rate limit), G-35 (голос), G-02/G-03 (MCP scopes/GET).
2. **Затем**: G-04-G-10 (redaction/validation/proposals), G-15/G-27-G-31 (бюджеты), G-47-G-48 (трассировка).
3. **Потом**: G-21-G-25 (MCP conformance), G-36-G-46 (инструменты, документы, автономность).
4. **В конце**: G-49-G-54 (метрики, eval, нагрузка), memory/skills/learning.
