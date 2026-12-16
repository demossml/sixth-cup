# Аудит Гриши 2.0: безопасность, токены, автономность и голос

Дата: 2026-12-16
Статус: аудит завершён; код в рамках аудита не менялся.

## 1. Итог

Гриша 2.0 находится в состоянии **рабочего MVP ядра**:
- есть tool-calling runtime, 13 инструментов, MCP endpoint, чат в админке, proposal-механизм;
- есть базовая защита от injection/secret leak и зачатки бюджетов.

Но до безопасного «делай всё сам» и голосового ввода как в T3 **не хватает критичных вещей**.

Блокирующие проблемы:
1. **Голосового ввода нет вообще** - ни frontend, ни backend, ни STT.
2. **MCP-инструменты нарушают изоляцию точек** - токен одной точки может читать склад/закупки/документы всех точек.
3. **Нет ограничений расхода токенов и rate limit** для `/ai/chat` и `/mcp`.
4. **Автономность отсутствует**: агент умеет читать и создавать предложения, но не умеет полноценно выполнять большинство действий; нельзя просто разрешить ему «всё» без политики и rollback.
5. **MCP не соответствует полноценному протоколу** (Streamable HTTP/SSE/сессии) и имеет scope bleed.

Текущий набор тестов проекта проходит: **226 файлов, 1564 теста**. Но по самому Грише 2.0 есть только 4 теста в `ai-assistant-v2.test.ts`.

---

## 2. Находки

### 2.1. Безопасность

| ID | Severity | Находка | Где |
|---|---|---|---|
| **G-01** | **P0** | Токен с доступом к одной точке может читать данные других точек через `stock.balances`, `purchases.invoices`, `documents.list`, `catalog.products`. Эти tools не применяют `ctx.storeUuids`. | `backend/src/modules/ai/tools/business.ts` |
| **G-02** | **P1** | Scope bleed в MCP: `timesheet:read` разрешает все MCP read tools, `timesheet:propose` - все MCP propose tools. | `backend/src/modules/ai/mcp.ts:11-12` |
| **G-03** | **P1** | MCP `GET /mcp` доступен без авторизации и раскрывает количество инструментов. | `backend/src/modules/ai/mcp.ts:55` |
| **G-04** | **P1** | Аргументы tool calls пишутся в `ai_tool_runs.args_json` без redaction. | `backend/src/modules/ai/runtime.ts:113`, `backend/src/modules/ai/mcp.ts:51` |
| **G-05** | **P1** | Финальный ответ и user message сохраняются в `ai_messages` без redaction; ошибки провайдера пишутся в `ai_turns.error_text` без очистки. | `backend/src/modules/ai/runtime.ts`, `observability.ts` |
| **G-06** | **P1** | `redactSecrets` покрывает только несколько форматов (`sk-`, `agt-`, JWT, 16 цифр); не покрывает произвольные ключи, телефоны, email, токены в query/JSON. | `backend/src/modules/ai/security.ts` |
| **G-07** | **P1** | `sanitizeExternal` определён, но нигде не используется; внешний контент не оборачивается в `<external_content>`. | `backend/src/modules/ai/security.ts` |
| **G-08** | **P1** | Нет валидации аргументов tools по `inputSchema` перед `execute`. Модель/внешний MCP-клиент может прислать произвольные типы/огромные массивы. | `backend/src/modules/ai/runtime.ts`, `tools/registry.ts` |
| **G-09** | **P1** | `ai_proposals` не имеет `base_state_hash`, срока действия и idempotency-проверки. Proposal можно применить после изменения данных. | `backend/src/modules/ai/proposals.ts`, migration 135 |
| **G-10** | **P1** | Approve `ai_proposals`: создание накладной и обновление статуса не обёрнуты в одну транзакцию; не проверяется существование `stockItemId`; нет аудита отдельного действия approve в `ai_tool_runs`. | `backend/src/modules/ai/proposals.ts` |
| **G-11** | **P1** | Старые `/api/admin/ai/*` endpoints (`/ai/ask`, `/ai/anomaly-explain`, `/ai/content-draft` и др.) работают отдельно и обходят новый security/runtime/trace/budget слой. | `backend/src/modules/admin/ai.ts` |
| **G-12** | **P1** | `reject` proposal разрешён accountant (запрещён только viewer), тогда как approve запрещён accountant. Непоследовательная ролевая политика. | `backend/src/modules/ai/routes.ts:43` |
| **G-13** | **P1** | Все `ai_threads` доступны любому admin-пользователю через `/ai/threads` и `/ai/threads/:id`; нет привязки thread к пользователю/роли/точке. | `backend/src/modules/ai/routes.ts` |
| **G-14** | **P2** | `scanInjection` реализован простыми regex: легко обходится base64/unicode/пробелами/перефразированием; нет проверки входящих сообщений и голосового транскрипта. | `backend/src/modules/ai/security.ts` |
| **G-15** | **P2** | `/ai/chat` и `/mcp` не имеют rate limit; `agent/routes.ts` rate limit есть, но он не применяется к новым endpoint-ам. | `backend/src/modules/ai/routes.ts`, `mcp.ts` |
| **G-16** | **P2** | Нет CSRF/Origin-проверки для `/api/admin/ai/*` (если используется cookie-сессия); текущая защита зависит только от заголовка/локального токена. | `backend/src/modules/ai/routes.ts` |
| **G-17** | **P2** | API-ключ DeepSeek хранится в `app_settings` без шифрования/отдельного секрет-хранилища. | `backend/src/lib/aiSettings.ts` |
| **G-18** | **P2** | `approveAiProposal` не проверяет storeUuid payload против прав менеджера; при мультиточечном менеджменте возможен выбор чужой точки. | `backend/src/modules/ai/proposals.ts` |
| **G-19** | **P2** | MCP `tools/call` не ограничивает время выполнения отдельного tool, нет cancellation; долгий tool блокирует запрос. | `backend/src/modules/ai/mcp.ts`, `runtime.ts` |
| **G-20** | **P2** | HTTP-ответы ошибок tool (`Ошибка инструмента: ...`, provider error body) могут раскрывать внутренние сообщения/детали. | `backend/src/modules/ai/runtime.ts`, `mcp.ts` |

### 2.2. MCP

| ID | Severity | Находка | Где |
|---|---|---|---|
| **G-21** | **P1** | `/mcp` - самописный JSON-RPC, не полноценный MCP: нет Streamable HTTP/SSE, сессий, `Mcp-Session-Id`, корректного handshake/version negotiation, `prompts/get`. | `backend/src/modules/ai/mcp.ts` |
| **G-22** | **P1** | `prompts/list` рекламирует промпты, но метод `prompts/get` не реализован; строгий MCP-клиент получит ошибку. | `backend/src/modules/ai/mcp.ts` |
| **G-23** | **P1** | `tools/list` не учитывает store scope в описании и не проверяет schema при `tools/call`. | `backend/src/modules/ai/mcp.ts`, `tools/registry.ts` |
| **G-24** | **P2** | `resources/list` содержит только `coffee://glossary`; нет ресурсов по точкам/меню/техкартам, хотя план их предусматривал. | `backend/src/modules/ai/mcp.ts` |
| **G-25** | **P2** | MCP tool runs не привязаны к `correlationId` и token id/name; нельзя понять, кто вызвал tool. | `backend/src/modules/ai/mcp.ts`, `observability.ts` |

### 2.3. Бюджеты токенов и стоимость

| ID | Severity | Находка | Где |
|---|---|---|---|
| **G-26** | **P0** | Нет ограничения на количество запросов `/ai/chat` и `/mcp`: можно бесконечно жечь токены/STT и создавать нагрузку. | `routes.ts`, `mcp.ts` |
| **G-27** | **P1** | `hardMaxTokens`, `softMaxTokens`, `maxExtensions` из `budgets.ts` фактически не используются runtime-ом; в провайдер уходит только `initialMaxTokens` (для chat всегда `simple` = 512). | `backend/src/modules/ai/runtime.ts`, `budgets.ts` |
| **G-28** | **P1** | Нет учёта входного контекста и общего лимита токенов на ход/пользователя/день/месяц. История - 20 сообщений без оценки размера, tool result обрезается до 12 000 символов, до 4 шагов. | `runtime.ts`, `ai_messages` |
| **G-29** | **P1** | `input_tokens/output_tokens` пишутся только если провайдер вернул usage; fallback и ошибки не учитываются. Нет стоимости в ₽, нет дневного/месячного лимита и админ-дашборда. | `runtime.ts`, `observability.ts` |
| **G-30** | **P1** | Нет fallback/retry политики моделей, хотя `build` бюджетов и план предусматривали fallback-цепочку. | `runtime.ts` |
| **G-31** | **P1** | Нет ограничения на количество/размер tool-result и на количество одновременных запросов; один tool может вернуть сотни строк. | `business.ts`, `runtime.ts` |
| **G-32** | **P2** | `resolveBudget({kind:'chat'})` всегда даёт `simple`; анализ/документы/предложения не повышают профиль сложности. | `budgets.ts`, `runtime.ts` |
| **G-33** | **P2** | `ai_tool_runs` хранит args/result до 4000 символов без retention/ротации; при активной работе таблица растёт неограниченно. | `observability.ts` |
| **G-34** | **P2** | Голосового канала ещё нет, поэтому нет лимитов на аудио/STT-стоимость (это надо заложить до внедрения). | — |

### 2.4. Функциональность и автономность

| ID | Severity | Находка | Где |
|---|---|---|---|
| **G-35** | **P1** | Нет голосового ввода: ни `MediaRecorder/getUserMedia`, ни `/voice/transcribe`, ни STT-адаптера, ни глобальной кнопки на страницах. | весь проект |
| **G-36** | **P1** | Агент пока **не может делать всё сам**: только 13 read/propose tools; отсутствуют инструменты меню, товаров, техкарт, цен, заказов, лояльности, очереди, фоновых задач. | `tools/business.ts` |
| **G-37** | **P1** | Нет приёма файлов и документов: нет XLSX/CSV/PDF/OCR extraction, загрузки, валидации, предпросмотра. `documents.propose_purchase_invoice` принимает только уже структурированные строки. | `tools/business.ts`, `Assistant.tsx` |
| **G-38** | **P1** | Apply proposal поддерживает только `purchase_invoice_draft`; нет меню/техкарт/товаров/закупочных заказов/списаний; для табеля отдельный механизм `agent_change_proposals`, не объединённый с `ai_proposals`. | `ai/proposals.ts`, `agent/proposals.ts` |
| **G-39** | **P1** | Нет фоновых задач/cron, проактивных сводок, проверки аномалий по расписанию. | отсутствует |
| **G-40** | **P1** | Нет памяти/правил/персоны/skills/learning; история есть только как сообщения в thread. | отсутствует |
| **G-41** | **P1** | Нет внешнего MCP-клиента и whitelist внешних MCP-серверов; `/mcp` работает только как входящий endpoint. | `ai/mcp.ts` |
| **G-42** | **P2** | Нет streaming ответа и отмены запроса; UI ждёт весь ответ и не показывает процесс. | `runtime.ts`, `Assistant.tsx` |
| **G-43** | **P2** | UI `Assistant` не загружает историю thread при перезагрузке, не передаёт выбранную точку/контекст, показывает предложения без diff/preview. | `frontend-admin/src/pages/Assistant.tsx` |
| **G-44** | **P2** | Старые быстрые сценарии `/ai/*` и новые chat tools живут параллельно: разные ответы, разные источники данных, разный уровень безопасности. | `admin/ai.ts`, `ai/*` |
| **G-45** | **P2** | Нет undo/rollback для применённых предложений и автономных действий. | `ai/proposals.ts`, `agent/proposals.ts` |
| **G-46** | **P2** | Нет уведомлений о предложениях/ошибках/лимитах (кроме UI на странице Assistant). | отсутствует |

### 2.5. Runtime и наблюдаемость

| ID | Severity | Находка | Где |
|---|---|---|---|
| **G-47** | **P1** | `ai_tool_runs` не содержит `correlation_id`, `token_id/user_id`, `store_uuid`; MCP-вызовы имеют `turn_id=NULL`. Полная цепочка аудита не восстанавливается. | `observability.ts`, `mcp.ts` |
| **G-48** | **P1** | Нет админ-UI/API для просмотра трейсов tool calls и расходов по пользователям/точкам; `/ai/threads/:id` отдаёт только последние 100 tool runs без correlation. | `routes.ts` |
| **G-49** | **P2** | Нет error taxonomy и метрик (latency p95, tool errors, provider errors, fallback rate, token cost). | `observability.ts` |
| **G-50** | **P2** | `finishTurn`/`recordToolRun` глотают ошибки записи; при сбое БД аудит может молча потеряться. | `observability.ts` |
| **G-51** | **P2** | Провайдерский ответ `error` и `finish_reason` не проверяются; обрезанный ответ/пустой ответ не диагностируется. | `runtime.ts` |

### 2.6. Тесты

| ID | Severity | Находка | Где |
|---|---|---|---|
| **G-52** | **P1** | Всего 4 теста на Гришу 2.0; нет тестов на: store isolation, scope bleed, rate limit, budgets, token accounting, MCP protocol conformance, proposal stale/idempotency, document validation, voice, UI, hostile prompts. | `backend/src/__tests__/ai-assistant-v2.test.ts` |
| **G-53** | **P2** | Нет golden/eval-набора вопросов с эталонными цифрами по реальным данным (выручка, маржа, пики, склад, табель). | отсутствует |
| **G-54** | **P2** | Нет нагрузочных/латентных тестов и тестов на длинный контекст. | отсутствует |

---

## 3. Матрица автономности: что можно, что нельзя

| Уровень | Действия | Сейчас | Для «делай всё сам» |
|---|---|---|---|
| **L0** | чтение, ответы, анализ, поиск | есть (частично) | можно всегда |
| **L1** | черновики/предложения | есть для табеля и накладной | расширить на все домены |
| **L2** | безопасные обратимые изменения | нет | только после policy engine + rollback + лимиты |
| **L3** | финансы, склад, табель, проведение документов | нет | только с порогами/подтверждением/аудитом |
| **L4** | необратимое (удаление, закрытие периода, выплаты) | запрещено | запрещать или только owner + подтверждение |

Ответ на вопрос «может ли он делать абсолютно всё сам без меня»:
- **технически сейчас нет** - не хватает инструментов, документов, apply, фоновых задач, voice;
- **безопасно полностью без участия нельзя** - нужны политика, лимиты, rollback, audit и запрет на необратимые действия;
- целевой режим - **автономия в рамках политики**: L0-L1 всегда, L2 автоматически после включения, L3 по порогам/подтверждению, L4 запрещено/owner-only.

---

## 4. Голосовой ввод: аудит и рекомендация

### Текущее состояние
В `sixth-cup` **нет ни одной строки** voice/audio/MediaRecorder/getUserMedia/STT. Это P0 для требования «как в T3».

### Что нужно
1. **Глобальный UI**
   - плавающая кнопка/микрофон на всех страницах после логина;
   - хоткей (например, `Cmd/Ctrl+Shift+Space`);
   - push-to-talk или toggle;
   - состояния: запись, распознавание, ошибка, отмена;
   - вставка текста в поле ввода/предпросмотр перед отправкой;
   - мобильная кнопка;
   - настройка/разрешение микрофона;
   - fallback на текст.

2. **Backend**
   - `POST /api/admin/ai/voice/transcribe`;
   - auth + rate limit + max duration (60 сек) + max size (10 МБ);
   - проверка формата (`webm/opus`, `wav`, `mp3`, `ogg`);
   - временный файл в защищённой папке, удаление после ответа;
   - STT adapter;
   - injection scan + redaction транскрипта;
   - опционально стриминг частичного текста (WebSocket/SSE);
   - не хранить аудио/сырой текст в логах по умолчанию.

3. **STT-варианты**
   - **локальный faster-whisper** (как в Griha `packages/stt` / `stt_local.py`):
     - плюсы: приватность, офлайн;
     - минусы: Python/venv, CPU/GPU, задержка, вес.
   - **внешний STT API**:
     - плюсы: качество/простота;
     - минусы: данные уходят наружу, цена, лимиты.
   - **Web Speech API**:
     - плюсы: минимум кода;
     - минусы: нестабильно в Safari/Chrome, privacy.
   - **рекомендация**: локальный faster-whisper как основной, внешний провайдер как опциональный fallback через настройку; браузерный API не как основной.

4. **Голосовые команды**
   - голосовой текст проходит те же tools/ограничения;
   - голос не может сам применить proposal;
   - L3/L4 действия требуют подтверждения голосом/кнопкой;
   - лимит на длину/стоимость голосового запроса.

5. **Проверка**
   - Chrome/Safari/mobile;
   - отказ в доступе к микрофону;
   - тишина/шум/длинная запись;
   - отмена;
   - потеря сети;
   - injection через голос;
   - латентность STT + LLM;
   - удаление временных аудио.

---

## 5. Приоритетный план исправлений после аудита

### P0 - до включения для пользователей
1. Закрыть утечку store scope в MCP tools (`stock.balances`, `purchases.invoices`, `documents.list`, `catalog.products`).
2. Добавить rate limit и лимиты запросов на `/ai/chat`, `/mcp`, `/voice`.
3. Реализовать голосовой ввод end-to-end (UI + backend + STT + лимиты + приватность).

### P1 - безопасность и управляемость
4. Разделить scopes MCP (`mcp:read`, `mcp:propose`, `timesheet:*`) без расширения прав.
5. Валидировать аргументы tools по JSON Schema; ограничить размеры.
6. Ввести redaction args/results/messages/errors/threads; убрать raw args из `ai_tool_runs`.
7. Ввести `base_state_hash`, expiry, транзакционный approve и полную валидацию payload в `ai_proposals`; объединить/связать с `agent_change_proposals`.
8. Ввести реальные token budgets: input context cap, per-turn/day/month, cost, usage dashboard; подключить soft/hard caps, fallback.
9. Ввести correlationId/user/token/store в tool runs, retention, admin trace viewer.
10. Перевести старые `/ai/*` endpoints на новый runtime или выключить.
11. Закрыть MCP conformance: официальный SDK / Streamable HTTP/SSE, prompts/get, resources, sessions, auth.

### P1-P2 - функциональность для автономии
12. Достроить инструменты: меню, товары, техкарты, цены, заказы, склад, лояльность, очередь, документы.
13. Документы: XLSX/CSV/PDF/OCR -> extraction -> validation -> preview -> proposal -> approve.
14. Apply-механизм для всех типов proposals + undo/rollback.
15. Фоновые задачи/сводки/аномалии; skills/learning/память по правилам.
16. Streaming ответа, история thread в UI, передача store context, diff proposals.

### P2 - тесты и наблюдаемость
17. Golden/eval-набор реальных вопросов и цифр.
18. Red-team тесты prompt injection, scope escape, rate limit, token budget, MCP conformance, voice.
19. Метрики latency/tokens/cost/error rate и retention.
20. UX-тесты голоса на desktop/mobile.

---

## 6. Критерии повторной проверки

После исправлений аудит повторить по тем же ID:
- MCP-токен точки A не видит данные точки B;
- `/ai/chat` без лимита не может уйти в бесконечный цикл;
- usage/cost отображаются, лимиты работают;
- proposals нельзя применить после изменения состояния;
- голос работает с любой страницы, аудио удаляется, транскрипт проходит security;
- все критические действия имеют policy/approval/audit/rollback;
- тесты покрывают все P0/P1.
