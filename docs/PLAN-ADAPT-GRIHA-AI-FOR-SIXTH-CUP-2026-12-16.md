# План переделки и переноса нужных частей Griha AI в 6.7 Coffee

Дата: 2026-12-16

Источник: `demossml/grihaAi` (локально `/tmp/grihaAi`, коммит `2132048`).

Цель: не встраивать Griha целиком, а **аккуратно вытащить из него нужные проверенные идеи/модули**, адаптировать под стек `sixth-cup` (Hono + React-админка + SQLite + наши бизнес-сущности) и получить единого встроенного помощника + MCP-сервер для 6.7 Coffee.

Статус: план; код пока не менялся.

---

## 0. Рамки работ

### Что берём из Griha
- безопасность и approval;
- injection/secret defense;
- наблюдаемость и трейсы;
- бюджеты генерации, fallback, context compaction;
- MCP-идеи: allowlist, credential scope, errors-as-result, injection scan;
- документы/OCR/рендер-отчёты - после адаптации;
- skills/learning lifecycle - в поздних фазах;
- тесты как образец покрытия, не копировать автоматически.

### Что не берём
- pi.dev runtime и `.pi/extensions`;
- Telegram-бота, TelegramSessionPool, chat/session/ACL в Telegram;
- `~/.grish-ai` хранилища;
- users.json и `adminApiKey` из `apps/api`;
- `execute_code` / runsc / gVisor (нам не нужен запуск кода моделью);
- глобальные in-memory singleton-ы памяти;
- чужие domain-сущности (expenses, meetings, CRM, travel) без адаптации;
- копирование файлов без проверки лицензии/авторства и зависимостей.

### Принцип переноса
Каждый файл Griha получает один из статусов:
- **COPY** - почти без изменений после проверки зависимостей;
- **ADAPT** - взять логику, переписать импорты/хранилище/интерфейс;
- **IDEA** - взять только архитектурную идею и написать своё;
- **DISCARD** - не брать.

---

## 1. Инвентаризация источника: что где лежит

### 1.1. Безопасность и approval
Источники в Griha:
- `apps/agent/src/runtime/security/approval.ts`
- `apps/agent/src/runtime/security/risk.ts`
- `apps/agent/src/runtime/security/injection.ts`
- `apps/agent/src/runtime/security/files.ts`
- `apps/agent/src/utils/security/injection-gate.ts`
- `apps/agent/src/utils/security/secret-filter.ts`
- `apps/agent/src/sandbox/env-scrub.ts`
- `apps/agent/.pi/extensions/approval-gate/*`
- `apps/agent/.pi/extensions/gateway/index.ts`
- тесты: `tests/unit/security*.test.ts`, `security-injection.test.ts`, `approval-service.test.ts`, `env-scrub.test.ts`

Что берём:
- модель риска side-effect;
- approval gate;
- injection-скан внешнего контента;
- secret-filter;
- allowlist env;
- оборачивание внешнего контента как данных, а не инструкций.

Что не берём:
- Telegram/pi-обвязку;
- runsc/sandbox исполнения кода;
- файловые корни Telegram;
- логику gateway под pi.dev.

### 1.2. Наблюдаемость
Источники:
- `packages/observability/src/*`
- `apps/obs-cli/src/*`
- `apps/agent/src/runtime/observability/*`
- `apps/agent/.pi/extensions/obs-tools/index.ts`
- docs: `OBSERVABILITY.md`, `docs/agent/tracing.md`, `docs/agent/metrics.md`

Что берём:
- JSONL/spans/correlationId;
- redaction секретов;
- события tool start/end/error;
- запросы по трейсам;
- метрики latency/usage/error taxonomy.

Куда адаптируем:
- `backend/src/modules/ai/observability/` или пакет `packages/ai-observability`;
- в нашей БД - таблица `ai_tool_runs`/`ai_turn_traces` + JSONL-файл для отладки;
- связать с существующим `logBuffer`, но не смешивать сырые секреты.

### 1.3. Бюджеты, роутинг, fallback, контекст
Источники:
- `apps/agent/src/runtime/generation/*`
- `apps/agent/src/runtime/routing/*`
- `apps/agent/src/runtime/model/fallback-chain.ts`
- `apps/agent/src/runtime/context/*`
- `apps/agent/src/context/ContextBuilder.ts`
- `packages/shared-types` - типы конфигурации моделей.

Что берём:
- профили бюджета (trivial/simple/medium/complex);
- hard cap и расширение бюджета;
- сначала правила, потом LLM-классификатор;
- fallback-цепочку провайдеров;
- compaction/prune/summary истории.

Куда:
- новый оркестратор `backend/src/modules/ai/runtime/`;
- текущий `aiSettings` расширить поддержкой fallback-моделей/провайдеров;
- текущий DeepSeek оставить основным, но не зашивать его в логику агента.

### 1.4. MCP
Источники:
- `apps/agent/src/runtime/mcp/registry.ts`
- `apps/agent/src/runtime/mcp/transport.ts`
- `apps/agent/src/runtime/mcp/runsc-spawn.ts`
- `apps/agent/.pi/extensions/mcp-runtime/*`
- `apps/render-cli/src/mcp/server.ts`
- docs: `EXTERNAL-TOOLS.md`

Что берём:
- реестр серверов/инструментов;
- явный allowlist инструментов;
- `credentialScope` и изоляцию env;
- discovery и вызов tools;
- таймауты и ошибки как результат;
- injection-скан результатов.

Что переписываем:
- транспорт - через официальный MCP TypeScript SDK (stdio + Streamable HTTP), а не самописный JSON-RPC;
- нам нужны **и MCP-сервер, и MCP-клиент**, а в Griha в основном клиент к внешним серверам;
- `render-cli` MCP-сервер - только как пример, не как основа.

### 1.5. Документы, OCR, отчёты
Источники:
- `apps/agent/.pi/extensions/documents/*`
- `apps/agent/src/services/documents/*` (по структуре репозитория)
- `apps/agent/.pi/extensions/excel-export/index.ts`
- `packages/report-data/src/*`
- `packages/render-contracts/src/*`
- `packages/render-tools/src/*`
- `apps/render-cli/src/*`
- docs: `PDF_REPORTS.md`, `REPORT_DATA.md`, `EXCEL_EXPORTS.md`, `IMPLEMENTATION-NOTES-COFFEE67.md`

Что берём:
- идею строгого извлечения в структуру;
- нормализацию поставщиков/категорий;
- валидаторы и предпросмотр;
- шаблоны PDF/отчётов (sales/profit/expense/meeting);
- Excel-экспорт;
- MCP-инструмент рендера.

Что адаптируем:
- доменные модели Griha (expenses/meetings) заменить на наши:
  - накладные закупки;
  - прайс-листы;
  - техкарты;
  - инвентаризации/списания;
  - отчёты по продажам/марже/табелю;
- хранилище - наша БД и uploads, не `~/.grish-ai`.

### 1.6. Память, сессии, skills, learning
Источники:
- `apps/agent/src/runtime/memory/*`
- `apps/agent/src/runtime/session/*`
- `apps/agent/src/runtime/skill/*`
- `apps/agent/src/runtime/learning/*`
- `packages/skills/src/*`
- docs: `MEMORY-AUDIT`, `SKILLS.md`, `LEARNING.md`

Что берём:
- сессии/история по пользователю/чату;
- идею RRF/FTS+vector позже;
- `SKILL.md` как процедурные инструкции;
- learning loop: experience -> quality -> proposal -> approve -> rollback;
- запрет auto-write production skills.

Что не берём сразу:
- глобальные in-memory singleton-ы;
- auto-learning в первой версии;
- все 31 навык Griha - только нужные кофейные сценарии.

### 1.7. Авторизация/токены
Источники:
- `apps/api/src/auth.ts` - один `adminApiKey`;
- `packages/shared-types` - `adminApiKey`, `apiKey` провайдера, `mcp.servers[].env`, `credentialScope`, `allowedTools`;
- `apps/agent/src/runtime/generation/*` - token budgets (не авторизация);
- `apps/agent/.pi/extensions/first-run-setup/*` - настройка ключей провайдера.

Вывод:
- **не копировать** `adminApiKey`/config.json как менеджер токенов;
- в `sixth-cup` уже есть `agent_api_tokens` (hash, scopes, storeUuids, expiry, revoke, rate limit) - расширить его под MCP;
- взять идею `credentialScope` + per-server env/allowedTools для MCP-клиента.

### 1.8. Что явно DISCARD
- `apps/agent/.pi/extensions/telegram-bot/*`
- `apps/agent/src/services/UsersService.ts` + `users-command.ts` (Telegram ACL)
- `apps/agent/src/sandbox/*` и runsc
- `apps/agent/src/bot.ts` как процесс
- `apps/api` как отдельный сервис (кроме идей)
- `deploy/griha-ai*.service`
- `tools/memory-audit` (только как референс тестов)
- `n.md`, `n2.md` - рабочие заметки

---

## 2. Целевая структура в `sixth-cup`

```text
backend/src/modules/ai/
  runtime/
    orchestrator.ts        - tool-calling loop, лимиты, fallback
    budgets.ts             - профили генерации
    context.ts             - сборка/сжатие истории
    providers.ts           - DeepSeek/OpenAI-compatible адаптер
  tools/
    registry.ts            - типизированный реестр инструментов
    analytics.ts           - продажи, пики, маржа, качество
    catalog.ts             - товары, категории, меню
    cost.ts                - техкарты, себестоимость, missing
    purchases.ts           - накладные, поставщики, склад
    timesheet.ts           - чтение табеля + предложения
    documents.ts           - извлечение/валидация/черновики
  mcp/
    server.ts              - MCP server /mcp
    client.ts              - MCP client для встроенного помощника
    registry.ts            - серверы/allowlist/credentialScope
  security/
    approval.ts            - risk/approval
    injection.ts           - scan/sanitize
    secret-filter.ts       - маскировка
    auth.ts                - проверка agent/MCP токенов
  observability/
    trace.ts               - correlationId, spans, tool events
    redact.ts
  documents/
    extract.ts             - XLSX/CSV/PDF/OCR -> JSON
    validate.ts            - суммы, дубли, поставщики, товары
    proposals.ts           - черновики документов
  proposals/
    service.ts             - общий proposal/approval/stale/audit
```

Существующие части `sixth-cup`, которые переиспользуем напрямую:
- `backend/src/modules/admin/analyticsV2/*`
- `backend/src/modules/admin/costTechCards.ts`
- `backend/src/modules/admin/productCost.ts`
- `backend/src/modules/admin/stock*.ts`
- `backend/src/modules/admin/purchases` / складские сервисы
- `backend/src/modules/staff/timesheet.ts`
- `backend/src/modules/admin/salesLines.ts`
- `backend/src/modules/admin/menuLayoutAi.ts`
- `backend/src/modules/agent/*` (токены/предложения)
- `frontend-admin/src/pages/Assistant.tsx` - заменить на чат/панель.

---

## 3. Карта переноса: что, откуда, зачем, как

| # | Из Griha | Зачем нам | Режим | Куда в 6.7 | Что убрать/адаптировать |
|---|---|---|---|---|---|
| 1 | `packages/observability` | Трейсы, redaction, JSONL, correlationId | ADAPT | `backend/src/modules/ai/observability`, `ai_tool_runs` | убрать CLI/локальные пути `~/.grish-ai`; писать в нашу БД + JSONL |
| 2 | `runtime/security/{risk,approval,injection,files}.ts` | Безопасность side-effect и внешнего контента | ADAPT | `ai/security` | убрать pi/Telegram; approval через наши proposals/tokens |
| 3 | `utils/security/injection-gate.ts`, `secret-filter.ts` | Защита от prompt injection и утечки секретов | COPY/ADAPT | `ai/security` | проверить импорты; использовать в MCP/documents/OCR |
| 4 | `sandbox/env-scrub.ts` | Не пробрасывать лишние env во внешние процессы | ADAPT | `ai/security/env.ts` | использовать только для запуска внешних MCP/render, не для execute_code |
| 5 | `runtime/generation/*` | Лимиты токенов, hard cap, бюджеты | COPY/ADAPT | `ai/runtime/budgets.ts` | убрать pi-типы/флаги; коэффициенты оставить |
| 6 | `runtime/routing/*`, `runtime/model/fallback-chain.ts` | Сначала правила, потом LLM; fallback моделей | ADAPT | `ai/runtime/orchestrator.ts` | наш provider adapter + `aiSettings` |
| 7 | `runtime/context/*` | Сжатие истории, prune, summary | ADAPT | `ai/runtime/context.ts` | хранить в наших `ai_threads/messages`, не в файлах pi |
| 8 | `runtime/mcp/{registry,transport}.ts`, `mcp-session.ts` | MCP allowlist, credential scope, tool policy | IDEA/ADAPT | `ai/mcp/*` | транспорт заменить на официальный MCP SDK; оставить credentialScope/allowlist/errors-as-result |
| 9 | `apps/render-cli/src/mcp/server.ts` | Пример MCP-инструментов рендера | IDEA | `ai/mcp/server.ts` | реализовать через SDK; инструменты `report.render`/`document.render` |
| 10 | `approval-gate` | Подтверждение опасных действий | IDEA/ADAPT | `ai/security/approval.ts` + существующий `agent_change_proposals` | все side-effect через proposal/approve |
| 11 | `apps/agent/src/services/documents/*` | Извлечение/OCR/парсинг документов | ADAPT | `ai/documents/extract.ts` | доменные модели заменить на накладные/техкарты/прайсы |
| 12 | `utils/security/normalizeSupplier` и парсеры чеков | Нормализация поставщиков/строк | IDEA/ADAPT | `ai/documents/normalize.ts` | переписать под наши supplier/product/stock_item |
| 13 | `packages/report-data` | Детерминированные данные отчётов | ADAPT | `ai/tools/reports.ts` | заменить expense на наши продажи/маржа/табель/склад |
| 14 | `packages/render-tools`, `render-contracts`, `apps/render-cli` | PDF/PPTX/Excel рендер отчётов | ADAPT/COPY | `packages/report-render` или `backend/src/lib/reportRender` | проверить зависимости; подключить как tool/worker |
| 15 | `packages/skills` | Skills как процедурные инструкции | IDEA/ADAPT | `backend/src/modules/ai/skills` | только кофейные skills: daily_brief, margin_audit, purchase_review, document_intake, timesheet_review |
| 16 | `runtime/learning/*` | Опыт -> quality -> proposal -> approve -> rollback | IDEA | `ai/proposals` + `ai/skills` | не auto-apply; перенести позже |
| 17 | `runtime/session/*`, `runtime/memory/*` | История и память диалога | IDEA | `ai_threads`, `ai_messages`, `ai_memory` | убрать singleton-ы; изоляция по пользователю/точке |
| 18 | `apps/api/src/auth.ts` | Понять, что не копировать | DISCARD | `agent_api_tokens` текущего 6.7 | у нас уже лучше: hash/scopes/expiry/revoke; добавить MCP scopes |
| 19 | `pi.dev` runtime и `.pi/extensions` | Интерфейс Гриши | DISCARD | наш Hono backend + React | не переносить |
| 20 | `telegram-bot`, `TelegramSessionPool` | Telegram-интерфейс | DISCARD | вне scope | при необходимости отдельный sidecar позже |

---

## 4. Этапы работ

### Этап 0. Аудит переносимости и права
1. Создать `docs/ADAPT-GRIHA-AI-INVENTORY.md` с таблицей каждого файла/модуля:
   - путь;
   - назначение;
   - зависимости (`@earendil-works/*`, `grammy`, `@griha/*`, `node:child_process`, fs, sqlite);
   - статус COPY/ADAPT/IDEA/DISCARD;
   - владелец/лицензия.
2. Проверить лицензию/авторство: в Griha нет LICENSE-файла; если код твой - зафиксировать это; если были соавторы/внешние источники - проверить права.
3. Проверить зависимости выбранных пакетов; исключить всё, что тянет pi.dev/Telegram.
4. Зафиксировать, что `execute_code`/runsc/Telegram не переносим.
5. Зафиксировать, что токены/авторизация остаются нашими (`agent_api_tokens`), а не `adminApiKey` Griha.

**Результат этапа:** матрица переноса, список конкретных файлов к копированию/переписыванию, оценка зависимостей.

### Этап 1. Безопасность и observability
1. Перенести/адаптировать:
   - risk/approval;
   - injection scan + sanitize;
   - secret-filter;
   - env allowlist;
   - trace/redaction/spans.
2. Создать таблицы:
   - `ai_threads`;
   - `ai_messages`;
   - `ai_tool_runs`;
   - `ai_turn_traces` (или JSONL + индексы).
3. Добавить в существующий `logBuffer`/admin логи redaction.
4. Написать тесты:
   - injection из документа/OCR/MCP;
   - секреты не попадают в trace/response;
   - side-effect без approval запрещён;
   - ошибка инструмента не ломает диалог.

**Результат:** единый безопасный слой для всех будущих инструментов.

### Этап 2. Runtime помощника: бюджеты, контекст, провайдеры
1. Вынести из Griha чистые функции бюджетов/маршрутизации/fallback/context и переписать под наш `aiSettings`.
2. Сделать provider adapter:
   - DeepSeek (текущий);
   - fallback-модель/провайдер (если настроена);
   - без ключа - детерминированный режим.
3. Добавить лимиты:
   - max steps;
   - max tokens;
   - timeout;
   - стоимость запроса;
   - запрет бесконечного цикла tool-calling.
4. История:
   - `ai_threads`/`ai_messages`;
   - compaction старых сообщений;
   - изоляция по пользователю и точке.

**Результат:** управляемый runtime, который не уходит в бесконечные вызовы и не теряет контекст.

### Этап 3. Business Tool Registry и MCP
1. Создать реестр инструментов с JSON Schema.
2. Обернуть существующие сервисы 6.7:
   - `analytics.summary`, `analytics.peaks`, `analytics.margin`, `analytics.cash`, `analytics.stock`, `analytics.quality`;
   - `catalog.products.search/get`;
   - `cost.techcards.list/get`, `cost.missing`;
   - `purchases.invoices.list/get`;
   - `stock.balances`;
   - `timesheet.get` + `timesheet.propose_change`;
   - `loyalty.customer.lookup` с маскировкой ПДн;
   - `documents.list`.
3. Поднять MCP-сервер `/mcp` на официальном SDK:
   - Streamable HTTP;
   - tools/resources/prompts;
   - `coffee://glossary`, `coffee://definitions`, `coffee://stores`;
   - auth через `agent_api_tokens`/MCP scopes;
   - allowlist и rate limit.
4. Подключить MCP-клиент внутри встроенного помощника к нашему же серверу.
5. Проверить MCP Inspector:
   - discovery;
   - tools/list;
   - вызов read tools;
   - запрет чужой точки;
   - запрет неизвестного tool.

**Результат:** и внешний MCP-агент, и внутренний помощник используют один набор безопасных инструментов.

### Этап 4. Новый встроенный Assistant
1. Заменить текущую страницу `Assistant.tsx`:
   - чат с историей;
   - потоковый ответ;
   - tool trace «какие данные смотрел»;
   - ссылки на экраны;
   - карточки источников и расчётов.
2. Перевести существующие сценарии:
   - `catalog-advice`;
   - `anomaly-explain`;
   - `shift-summary`;
   - `content-draft`;
   на новые инструменты/оркестратор.
3. Сохранить обратную совместимость старых `/api/admin/ai/*` endpoint-ов, пока UI не перейдёт.
4. Добавить fallback без ключа: детерминированные ответы по данным, не mock-текст.

**Результат:** помощник реально отвечает по данным, а не по маленькому snapshot.

### Этап 5. Единые proposals и approval
1. Расширить существующий `agent_change_proposals` на все типы:
   - табель;
   - меню/макет;
   - техкарта;
   - товар;
   - закупочная накладная;
   - документ.
2. Формат proposal:
   - `base_state_hash`;
   - `diff` было/станет;
   - валидация;
   - причина;
   - срок;
   - статус.
3. Применение:
   - только owner/manager;
   - через существующие доменные сервисы;
   - транзакция;
   - audit;
   - stale-check.
4. UI:
   - вкладка «Предложения»;
   - diff;
   - «Применить / Отклонить»;
   - ссылка на исходный экран.

**Результат:** агент ничего не пишет напрямую; все изменения подтверждаются человеком.

### Этап 6. Документы и рендер
1. Перенести/адаптировать:
   - извлечение XLSX/CSV;
   - PDF/OCR-пайплайн;
   - нормализацию поставщиков/позиций;
   - валидаторы сумм/дублей;
   - шаблоны рендера PDF/Excel (если нужны).
2. Сделать инструменты:
   - `document.extract`;
   - `document.validate`;
   - `document.propose_purchase_invoice`;
   - `document.propose_techcard`;
   - `report.render`.
3. Сценарий:
```text
upload -> extract -> validate -> match supplier/items ->
preview -> proposal -> approve -> создать черновик в нашем разделе
```
4. Интеграция с существующими импортами 6.7:
   - накладные закупки;
   - прайсы;
   - техкарты;
   - возвраты/списания/инвентаризации.
5. Защита: содержимое документа - данные, не инструкции; OCR/PDF сканируются injection-сканером.

**Результат:** агент умеет принимать документы и готовить черновики, не проводя их сам.

### Этап 7. Skills, память, learning (позже)
1. Перенести идею `SKILL.md` и версионирования:
   - `daily_brief`;
   - `margin_audit`;
   - `purchase_review`;
   - `document_intake`;
   - `timesheet_review`.
2. Память:
   - по пользователю/точке;
   - без общих singleton-ов;
   - секреты фильтруются.
3. Learning:
   - feedback владельца -> proposal -> approve -> version;
   - никакого auto-apply;
   - rollback.
4. RRF/vector-поиск - только когда появятся реальные документы/регламенты.

**Результат:** агент улучшается на опыте, но без самовольного изменения правил.

### Этап 8. Проверка, пилот, выкат
1. Backend tests:
   - auth/scopes;
   - MCP protocol;
   - tool registry;
   - proposals;
   - documents;
   - injection/security;
   - budgets/fallback.
2. Frontend tests:
   - Assistant chat;
   - tool trace;
   - proposals UI;
   - document upload/preview.
3. Eval-набор реальных вопросов по 6.7:
   - выручка за день;
   - пики по дням;
   - маржа и missing-себестоимость;
   - остатки/накладные;
   - табель;
   - документ из PDF/XLSX.
4. Feature flags:
   - `AI_ASSISTANT_V2=0` по умолчанию;
   - включение после пилота.
5. Rollout:
   - миграции;
   - backend;
   - frontend;
   - проверка на одной точке;
   - затем все точки.

---

## 5. Что получится в итоге

- Единый встроенный помощник в админке 6.7.
- Наш MCP-сервер `/mcp` с бизнес-инструментами.
- Внешние MCP-агенты работают через scoped-токены и не имеют доступа к БД напрямую.
- Все изменения - только через предложения и подтверждение.
- Документы принимаются через извлечение -> проверку -> предпросмотр -> подтверждение.
- Наблюдаемость, бюджеты, fallback и защита от инъекций - из лучших частей Griha, но в нашем стеке.
- Никакой зависимости от pi.dev, Telegram и `~/.grish-ai`.

## 6. Ближайший практический шаг

Перед кодом сделать **инвентарную таблицу переноса** (`docs/ADAPT-GRIHA-AI-INVENTORY.md`):
- конкретные файлы Griha;
- зависимости каждого;
- лицензия/авторство;
- COPY/ADAPT/IDEA/DISCARD;
- во что превращается в `backend/src/modules/ai/*`;
- какие тесты переносим/пишем заново.

После утверждения этой таблицы начинать с этапов 1-3 (безопасность + runtime + Tool Registry/MCP), потому что от них зависят все остальные части.
