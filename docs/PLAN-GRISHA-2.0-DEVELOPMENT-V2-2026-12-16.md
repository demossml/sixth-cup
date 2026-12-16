# План развития Гриши 2.0 v2

Дата: 2026-12-16
Заменяет: `docs/PLAN-GRISHA-2.0-DEVELOPMENT-2026-12-16.md` (v1)
Основание:
- `docs/AUDIT-GRISHA-2.0-2026-12-16.md` (G-01 - G-54);
- `docs/AUDIT-OF-GRISHA-2.0-DEVELOPMENT-PLAN-2026-12-16.md` (H-01 - H-18);
- текущий код `sixth-cup` и накопленные решения.

Цель v2: превратить направления v1 в исполнимый, проверяемый и безопасный план внедрения.

---

## 0. Ключевые решения

**Решение 2026-12-16: от внешнего MCP отказались.** Агент работает через собственное ядро и Tool Registry; MCP-сервер/клиент из кодовой базы удалены, соответствующие пункты плана закрыты отказом.

1. LLM диалога - провайдер-адаптер, сейчас `deepseek/deepseek-flash`; заменить можно без изменения tools.
2. STT:
   - **GigaAM v3 E2E-RNN-T** - основной для русского;
   - **faster-whisper large-v3-turbo** - fallback для смешанного языка/недоступности;
   - внешний STT API - последний fallback по явному разрешению;
   - GigaAM не является LLM и не заменяет модель диалога.
3. Все AI-действия идут через **Tool Registry**, без произвольного SQL/кода.
4. Read-инструменты доступны по scopes; изменения - только через proposals + approve.
5. Автономность - по политике L0-L4; «делать всё сам» = автономия в рамках политики, а не безлимитный доступ.
6. Старые `/api/admin/ai/*` endpoints переводятся на новый runtime и затем отключаются.
7. Голос доступен на любой странице админки после логина.
8. Каждый пункт аудита G-01 - G-54 имеет work package, тест и критерий приёмки (раздел 4).

---

## 1. Архитектура и контракты

```text
Admin UI (глобальный Voice Widget, Assistant, Proposals/Trace Viewer)
  -> /api/admin/ai/* + /api/admin/ai/voice/*
  -> AI Runtime:
       auth -> rate limit -> budget precheck -> tool loop
       -> security(validation, injection, redaction)
       -> observability(trace, cost)
       -> proposals / apply / undo
  -> Tool Registry -> domain services / DB
  -> MCP Server /mcp (official SDK or spec-compliant Streamable HTTP)
  -> MCP Client (allowlisted external servers)
  -> STT Worker: GigaAM v3 E2E-RNN-T primary, faster-whisper fallback
```

### 1.1. ToolExecutionContext

```ts
type ToolExecutionContext = {
  requestId: string
  correlationId: string
  actor: {
    kind: 'admin' | 'agent_token' | 'voice' | 'system'
    id: string
    role: 'owner' | 'manager' | 'accountant' | 'viewer' | 'agent'
  }
  tokenId: number | null
  scopes: string[]
  storeUuids: string[]
  source: 'assistant' | 'mcp' | 'agent_api' | 'voice' | 'cron'
  mode: 'read' | 'propose'
  deadlineMs: number
  locale: 'ru' | 'en'
  threadId?: number
}
```

Правила:
- deny-by-default: tool вызывается только если есть scope, mode и доступ к store;
- если tool работает с данными точек, он **обязан** применить `ctx.storeUuids`;
- если у token пустой `storeUuids` - доступ запрещён;
- глобальные справочники (например, список товаров без остатка) отдают только разрешённые/общие данные, но не смешивают store-specific остатки, цены и закупки;
- MCP `tools/list` фильтруется по scope/store;
- любой конфликт context -> `SCOPE_DENIED` / `STORE_DENIED`, без раскрытия чужих данных.

### 1.2. Matrix ролей и scopes

| Действие | viewer | accountant | manager | owner | agent token |
|---|---|---|---|---|---|
| читать чат/трейсы | свои/явно разрешённые | свои/разрешённые | свои + store | все | только свои |
| читать аналитику | scope | scope | store scope | все store | `analytics:read` + store |
| создавать proposal | нет | да, кроме платежей | да | да | `mcp:propose` + store |
| approve/reject proposal | нет | нет | да, в своих store | да | нет |
| менять настройки AI/токены | нет | нет | нет | да | нет |
| подтверждать L3/L4 | нет | нет | только свой store/порог | да | нет |

Scopes (минимальный набор):
`analytics:read`, `catalog:read`, `catalog:propose`, `techcards:read`, `techcards:propose`, `stock:read`, `stock:propose`, `purchases:read`, `purchases:propose`, `timesheet:read`, `timesheet:propose`, `documents:read`, `documents:propose`, `mcp:read`, `mcp:propose`, `payroll:read` (отдельно), `admin:ai`.

### 1.3. Tool contract

- каждый tool имеет:
  - `name`, `description`;
  - `inputSchema` (JSON Schema / Zod);
  - `outputSchema`/max size;
  - `mode: read | propose`;
  - `requiredScopes`;
  - `requiresStore`;
  - `timeoutMs` (default 10s, max 30s);
  - `maxRows/maxChars`;
- перед `execute`:
  - JSON parsing с лимитом 32 KB аргументов;
  - Zod/JSON Schema validation;
  - лимит массивов 200 элементов, строк 4000 символов;
  - проверка scope/store/deadline;
- результат:
  - максимум 6000 символов / 200 строк для LLM;
  - полный результат не отправляется в контекст, а сохраняется/агрегируется;
  - внешний контент проходит `sanitizeExternal` и `scanInjection`;
- ошибки: код + безопасное сообщение; сырые ошибки/стек не отдаются наружу.

---

## 2. Данные и миграции

Новые миграции (номера будут назначены по порядку; ориентир 136+):

### 2.1. Аудит и чаты
- `ai_threads`: `owner_kind`, `owner_id`, `store_uuids_json`, `title`, `created_at`, `updated_at`, `retention_until`.
- `ai_messages`: `role`, `content_redacted`, `tool_calls_json` (без секретов), `created_at`.
- `ai_turns`: `correlation_id`, `user_id`, `token_id`, `store_uuid`, `model`, `status`, `error_code`, `input_tokens`, `output_tokens`, `cost_kop`, `created_at`, `finished_at`.
- `ai_tool_runs`: `correlation_id`, `turn_id`, `user_id`, `token_id`, `store_uuid`, `tool_name`, `mode`, `args_redacted_json`, `result_redacted_json`, `ok`, `error_code`, `duration_ms`, `created_at`.

### 2.2. Предложения
- `ai_proposals`: `kind`, `store_uuid`, `title`, `summary`, `reason`, `payload_json`, `diff_json`, `base_state_hash`, `status`, `idempotency_key`, `expires_at`, `created_by`, `created_at`, `updated_at`, `decided_by`, `decided_at`, `applied_at`, `undo_json`, `error_code`.
- `agent_change_proposals` (существующая) - связать с `ai_proposals` или перенести на общий сервис, чтобы был один lifecycle.

### 2.3. Квоты и лимиты
- `ai_usage_daily`: `scope_kind`, `scope_id`, `day`, `input_tokens`, `output_tokens`, `cost_kop`, `stt_seconds`, `requests`.
- `ai_rate_limits` (или существующий rate-limit механизм, расширенный на AI/mcp/voice): `key`, `window_start`, `count`, `blocked_until`.

### 2.4. Голос
- `ai_stt_jobs`: `id`, `user_id`, `store_uuid`, `status`, `provider`, `model`, `duration_ms`, `latency_ms`, `error_code`, `audio_deleted_at`, `created_at` (без хранения самого аудио после обработки).

### 2.5. Миграция существующих данных
- backfill `correlation_id` для старых записей (nullable для legacy);
- заполнить `user_id/role` там, где возможно; иначе `legacy`;
- `ai_threads` без владельца: после миграции доступ только owner; для остальных - по явному решению;
- rollback-скрипты для каждой миграции;
- тест миграции на копии прод-схемы.

---

## 3. Бюджеты, стоимость, rate limits

### 3.1. Профили

| Профиль | Input cap | Output initial/soft/hard | Max steps | Timeout |
|---|---:|---:|---:|---:|
| chat | 8 000 токенов | 512 / 1024 / 2048 | 4 | 30 с |
| analytics | 12 000 | 1024 / 2048 / 4096 | 6 | 60 с |
| proposal | 12 000 | 1024 / 2048 / 4096 | 6 | 60 с |
| document | 16 000 | 2048 / 4096 / 8192 | 8 | 90 с |
| voice | 6 000 (транскрипт) | 512 / 1024 / 2048 | 4 | 60 с |

Контекст считается до отправки модели: system + history + tool results; при превышении - prune/compress старых сообщений/результатов или отказ `BUDGET_EXCEEDED`.

### 3.2. Квоты (значения по умолчанию, конфигурируемые)

| Область | Лимит |
|---|---:|
| `/ai/chat` rate | 20 запросов/мин на пользователя, 120/час |
| `/mcp` rate | 60 запросов/мин на токен, 10 `tools/call`/мин |
| `/voice/transcribe` | 20 запросов/мин, 60 сек аудио/запрос, 10 МБ |
| STT минуты | 120 мин/день на точку, 600/месяц |
| input tokens | 8-16k на запрос по профилю |
| output tokens | hard cap профиля |
| tool result | 6000 символов / 200 строк |
| tools per turn | 8, steps max 4-8 |
| дневной бюджет | 100k токенов/пользователь, 1M/точка (настраивается) |
| месячный бюджет | настраивается владельцем |

Поведение:
- 80% soft cap - warning в UI/логах;
- 100% hard cap - остановка с `BUDGET_EXCEEDED`;
- rate limit - HTTP 429 + `Retry-After`;
- fallback увеличивает usage-учёт и стоимость;
- cancellation/streaming останавливает генерацию и не списывает лишнее;
- стоимость считается по тарифу модели/STT в `cost_kop`; если цены нет - `cost_kop=null` + предупреждение.

### 3.3. Провайдер
- провайдер-адаптер: DeepSeek сейчас, другой OpenAI-compatible - через конфиг;
- retry с backoff только на сетевые/5xx ошибки, с лимитом попыток;
- fallback-модель указывается в конфиге;
- не менять провайдера автоматически между разными классами задач без явного флага.

---

## 4. Безопасность

### 4.1. Store isolation (P0)
- все tools с данными точек используют `ctx.storeUuids`;
- отдельный тест на каждый tool: токен точки A не получает точки B;
- глобальные агрегаты с несколькими store - только если token имеет все эти store.

### 4.2. Redaction и injection
- redaction применяется на входе, перед записью в БД, перед отдачей в UI и перед логированием;
- маскируются: API-ключи, Bearer/JWT, пароли, телефоны, email, номера карт, длинные токены, произвольные query-секреты;
- `sanitizeExternal` оборачивает внешние данные в `<external_content>` и не даёт им стать инструкциями;
- усиленный `scanInjection` + нормализация Unicode/base64/пробелов;
- голосовой транскрипт проходит тот же scan/redaction;
- ошибки провайдера очищаются перед возвратом и записью.

### 4.3. Секреты
- DeepSeek/STT ключи - в env/secret store, не в `app_settings` plaintext;
- миграция существующего ключа: перенести в env/secret store, удалить/обнулить из `app_settings`, ротация;
- запрет вывода секретов в логи/трейсы/UI.

### 4.4. Доступы
- threads привязаны к owner_id/role/store;
- approve/reject: owner/manager, единая матрица;
- manager не может approving proposals вне своих store;
- audit действия approve/reject.

### 4.5. Сеть/браузер
- CSRF/Origin-проверка для admin API при cookie-сценарии;
- CSP/безопасный рендер Markdown/HTML в чате (без XSS);
- timeout/cancellation tool calls;
- rate limit / concurrency limit.

---

## 5. MCP

- версия протокола фиксируется в конфиге;
- реализация через официальный SDK или полный Streamable HTTP/SSE:
  - `initialize` + version negotiation;
  - `Mcp-Session-Id`, session lifecycle;
  - `tools/list`, `tools/call`;
  - `resources/list`, `resources/read` (glossary, stores, techcards, menu);
  - `prompts/list`, `prompts/get`;
  - notifications/errors JSON-RPC.
- `/mcp` GET не отдаёт данные без auth;
- auth: bearer token, scopes, store list, expiry/revoke;
- per-tool timeout 10-30s, cancellation, rate limit;
- `tools/list` только разрешённые scopes/tools;
- каждый tool call пишет audit с correlationId/tokenId/store;
- внешний MCP client:
  - allowlist server names;
  - отдельные env/секреты;
  - ограничение tools;
  - запрет произвольного shell/network;
  - injection scan ответов.

---

## 6. Голосовой ввод (GigaAM)

### 6.1. Модель и провайдеры
1. **GigaAM v3 E2E-RNN-T** - primary для русского:
   - ~5.35% ошибок (B+), ~2 сек/30 сек, ~261 MB;
   - локальный worker;
   - проверить лицензию модели/весов перед деплоем.
2. **faster-whisper large-v3-turbo** - fallback:
   - смешанный рус/англ, низкая уверенность GigaAM, ошибка/таймаут/недоступность воркера.
3. внешний STT API - только при явном разрешении владельца.
4. Web Speech API - не основной.

`SttProvider`:
```ts
interface SttProvider {
  name: string
  transcribe(audio: Blob | Buffer, opts: {
    lang?: 'ru' | 'en'
    durationSec: number
    partial?: boolean
    hint?: string
  }): Promise<{ text: string; confidence?: number; provider: string; latencyMs: number }>
}
```

### 6.2. Backend API
```text
POST /api/admin/ai/voice/transcribe
  headers: auth token, Origin/CSRF
  content-type: multipart/form-data
  body: audio, durationSec, pageContext?
  response: { jobId, text, provider, confidence?, latencyMs }
```
- лимит 60 сек / 10 МБ;
- форматы: webm/opus, wav (16k mono), mp3, ogg;
- временный файл в защищённой папке, удаление после обработки;
- job queue, max concurrency (например 2), timeout;
- ошибки: `AUDIO_TOO_LONG`, `AUDIO_TOO_LARGE`, `UNSUPPORTED_FORMAT`, `STT_UNAVAILABLE`, `STT_TIMEOUT`, `RATE_LIMITED`;
- streaming/partial: WebSocket/SSE или chunked response, если runtime GigaAM поддерживает; иначе текст после остановки/короткими чанками;
- audit без хранения аудио; транскрипт проходит scan/redaction.

### 6.3. Frontend
- `VoiceProvider`/глобальная кнопка на всех страницах после авторизации;
- хоткей `Cmd/Ctrl+Shift+Space`, push-to-talk/toggle;
- состояния: запись, распознавание, ошибка, отмена;
- предпросмотр транскрипта, редактирование, отправить/вставить;
- мобильная кнопка/bottom sheet;
- контекст текущей страницы/точки/периода передаётся в запрос;
- отмена и повтор, fallback на клавиатуру;
- голос не обходит approval.

### 6.4. Бенчмарк и критерии
- 30-50 русских фраз (товары, числа, имена, бренды, команды);
- WER, latency first/final, RAM/CPU/GPU;
- цели: first partial < 2 с, final 10-сек фразы < 3 с, WER не хуже baseline T3/GigaAM теста;
- тесты fallback при недоступности GigaAM;
- проверить Safari/Chrome/Firefox/mobile.

---

## 7. Автономность и proposals

### 7.1. Уровни
| Уровень | Что | Автономность |
|---|---|---|
| L0 | чтение/анализ/поиск | всегда |
| L1 | draft/proposal | всегда |
| L2 | безопасное обратимое (например, черновик, пометка) | auto после флага |
| L3 | деньги/склад/табель/проведение | по порогам/подтверждению owner/manager |
| L4 | удаление/закрытие периода/выплаты | запрещено агенту или owner-only |

Матрица tool -> L0-L4 фиксируется в registry.

### 7.2. Lifecycle proposal
`pending -> approved/applied | rejected | expired | stale | failed`
- `base_state_hash` считается по каноническому JSON целевого состояния;
- при approve hash не совпал -> `stale`, не применять;
- `expires_at` (default 7 дней);
- `idempotency_key` для повторов;
- approve в одной транзакции: проверка статуса/hash + apply + update status + audit;
- `undo_json`/rollback для L2-L3, где возможно;
- запись в `ai_tool_runs`/audit с корреляцией;
- forbidden: применить proposal повторно или после смены периода.

### 7.3. Инструменты и домены
Расширить tools:
меню, товары, цены, техкарты/версии/технология, закупки/поставщики, склад/списания/инвентаризации, лояльность (маскировка ПДн), заказы/очередь, табель, документы.

### 7.4. Документы
- форматы MVP: CSV/XLSX; PDF с текстовым слоем; затем OCR изображений/сканов;
- лимит файла (например 20 МБ), тип/размер/вирусы-проверка;
- extraction -> JSON Schema/Zod -> deterministic validation:
  - поставщик, склад, товар, qty > 0, цена >= 0, сумма строк = total;
  - дубли/повторная загрузка;
  - дата/валюта;
- предпросмотр/diff, confidence, ошибки;
- только proposal, не авто-проведение;
- файл в quarantine/temp, retention/удаление;
- prompt injection из документа не исполняется.

### 7.5. Фоновые задачи, память, skills
- cron: утренняя сводка, аномалии, просроченные закупки, расхождения;
- память: только по явному согласию, изолирована по пользователю/точке, redaction;
- skills: `SKILL.md`, только кофейные сценарии;
- learning: experience -> proposal -> approve -> version -> rollback, без auto-apply.

---

## 8. Наблюдаемость и метрики

Поля/индексы:
- correlationId во всех turn/tool/STT;
- user/token/store;
- latency, tokens, cost, error_code, status;
- retention (например traces 30-90 дней, usage 13 месяцев, настраивается);
- admin UI:
  - list traces по user/token/store;
  - карточка turn: tools, args redacted, result redacted, timings, tokens, cost;
  - dashboard: requests, tokens, cost, errors, p95 latency, fallback rate, STT latency.

Метрики:
- success rate, tool error rate, provider error rate, fallback rate;
- token input/output per request, per user/day;
- cost_kop;
- STT duration/latency/queue wait;
- approval rate/rejection/stale rate.

Ошибки классифицировать: `AUTH`, `SCOPE_DENIED`, `STORE_DENIED`, `VALIDATION`, `RATE_LIMITED`, `BUDGET_EXCEEDED`, `PROVIDER`, `TOOL`, `STT`, `CONFLICT`, `INTERNAL`.

---

## 9. Трассировка G-01 - G-54

| Finding | WP/фаза | Решение | Acceptance |
|---|---|---|---|
| G-01 | WP0 / Phase0 | Store filter во всех tools + тест A/B | токен A не видит B |
| G-02 | WP1 / Phase0 | Разделить scopes; deny-by-default | scope matrix tests |
| G-03 | WP1 / Phase0 | Закрыть GET /mcp auth или удалить | GET без токена 401 |
| G-04 | WP1 / Phase1 | Redact args перед записью | тест отсутствия секрета в БД |
| G-05 | WP1 / Phase1 | Redact messages/errors | тест redaction |
| G-06 | WP1 / Phase1 | Расширить redaction PII/keys | unit cases |
| G-07 | WP1 / Phase1 | sanitizeExternal в pipeline | тест external content |
| G-08 | WP1 / Phase1 | Zod/JSON Schema validation tools | bad args rejected |
| G-09 | WP2 / Phase1 | base_state_hash/expiry/idempotency | stale proposal blocked |
| G-10 | WP2 / Phase1 | Atomic approve + stockItem check + audit | rollback on failure |
| G-11 | WP3 / Phase1 | Старые /ai/* -> новый runtime / disable | contract tests |
| G-12 | WP1 / Phase1 | Единая роль approve/reject | role matrix tests |
| G-13 | WP1 / Phase1 | Thread owner/role/store | access tests |
| G-14 | WP1 / Phase1 | Усиленный injection scan + voice | red-team cases |
| G-15 | WP0 / Phase0 | Rate limit chat/mcp | 429 tests |
| G-16 | WP1 / Phase1 | CSRF/Origin checks | negative tests |
| G-17 | WP1 / Phase1 | Secret store миграция | no key in app_settings/logs |
| G-18 | WP2 / Phase1 | Store check approve | manager scoped test |
| G-19 | WP1 / Phase1 | Tool timeout/cancel | timeout test |
| G-20 | WP1 / Phase1 | Safe error envelopes | no stack/secrets |
| G-21 | WP1 / Phase1 | Full Streamable HTTP/SSE MCP | protocol conformance |
| G-22 | WP1 / Phase1 | prompts/get | MCP client test |
| G-23 | WP1 / Phase1 | tools/list scopes + schema | MCP tools/call test |
| G-24 | WP1 / Phase1 | resources list/read расширить | resource tests |
| G-25 | WP1 / Phase1 | correlation/token/store в MCP audit | trace query test |
| G-26 | WP0 / Phase0 | Rate/quota для chat/mcp | load/429 tests |
| G-27 | WP4 / Phase2 | Enforce initial/soft/hard/maxSteps | budget tests |
| G-28 | WP4 / Phase2 | Context token cap/compaction | long context test |
| G-29 | WP4 / Phase2 | Usage/cost/daily/monthly | usage dashboard test |
| G-30 | WP4 / Phase2 | Retry/fallback provider | provider failure test |
| G-31 | WP4 / Phase2 | Tool result/row/concurrency caps | oversize test |
| G-32 | WP4 / Phase2 | Budget profile selection | profile tests |
| G-33 | WP4 / Phase2 | Retention/rotation traces | retention job test |
| G-34 | WP4 / Phase2 | Voice quotas/stt_seconds | voice rate tests |
| G-35 | WP5 / Phase0-3 | Voice end-to-end GigaAM UI/API/worker | voice e2e tests |
| G-36 | WP6 / Phase4 | Tools по всем доменам | tool inventory tests |
| G-37 | WP6 / Phase4 | Document intake CSV/XLSX/PDF/OCR | extraction tests |
| G-38 | WP2 / Phase4 | Apply для всех proposal kinds | apply matrix tests |
| G-39 | WP7 / Phase5 | Cron/background tasks | scheduled job tests |
| G-40 | WP7 / Phase5 | Memory/skills/learning | scoped memory tests |
| G-41 | WP8 / Phase4 | External MCP client allowlist | allowlist/deny tests |
| G-42 | WP3 / Phase2 | Streaming + cancel | SSE/cancel tests |
| G-43 | WP3 / Phase2 | UI history/store context/diff | UI tests |
| G-44 | WP3 / Phase1 | Убрать дублирование /ai/* | contract tests |
| G-45 | WP2 / Phase4 | Undo/rollback | undo tests |
| G-46 | WP3 / Phase2 | Notifications proposals/limits | notification tests |
| G-47 | WP1 / Phase1 | correlation/user/token/store в traces | trace schema tests |
| G-48 | WP1 / Phase2 | Admin trace/cost viewer | API/UI tests |
| G-49 | WP1 / Phase2 | Error taxonomy + metrics | metrics tests |
| G-50 | WP1 / Phase1 | Не глотать ошибки observability | failure injection |
| G-51 | WP4 / Phase2 | Provider error/finish_reason handling | provider cases |
| G-52 | WP9 / Phase4-5 | Full security/budget/voice tests | CI gates |
| G-53 | WP9 / Phase4 | Golden/eval dataset | golden pass |
| G-54 | WP9 / Phase4 | Load/latency/long context tests | thresholds pass |

---

## 10. Work packages и фазы

### Phase 0 - P0 hotfix (S)
- WP0: store isolation, rate limits, block public GET /mcp, MCP scope split.
- Exit: G-01, G-03, G-15, G-26, G-02 tests pass; no regression.

### Phase 1 - Security foundation + MCP conformance (L)
- WP1: context/scopes/validation/redaction/injection/secrets/roles/timeouts/errors/traces schema; MCP Streamable HTTP/SSE, prompts/get, resources, tokens.
- Depends: Phase0.
- Exit: G-04-G-14, G-16-G-25, G-47, G-49, G-50, G-51 pass tests.

### Phase 2 - Budgets, cost, observability, UI performance (M)
- WP3/WP4: token accounting, soft/hard caps, quotas, cost, fallback, streaming, cancel, trace viewer, notifications.
- Exit: G-27-G-34, G-42, G-43, G-46, G-48, G-51 gates; no budget bypass in red-team.

### Phase 3 - Voice production (M)
- WP5: GigaAM worker + fallback faster-whisper, endpoint/streaming, global widget, mobile, privacy, benchmark, quotas.
- Depends: Phase1 auth/rate/secret, Phase2 budget.
- Exit: G-34, G-35, voice tests; WER/latency benchmarks; audio deletion verified.

### Phase 4 - Tools, documents, proposals, autonomy (L)
- WP2/WP6/WP8/WP9: all domain tools, document intake, unified proposals/apply/undo, external MCP client, golden/eval, load tests.
- Exit: G-09/G-10/G-18/G-36-G-38/G-41/G-45/G-52-G-54 pass.

### Phase 5 - Background, memory, skills, learning (M)
- WP7: cron/anomalies/, scoped memory, skills, learning lifecycle.
- Exit: G-39, G-40; manual review; no auto-apply.

---

## 11. Rollout, flags, rollback, risks

### Rollout
1. Staging with temp DB + golden/eval + red-team.
2. Feature flags:
   - `AI_RUNTIME_V2`;
   - `AI_TOOLS_SCORES`;
   - `AI_VOICE_ENABLED`;
   - `AI_AUTONOMY_LEVEL`;
   - `MCP_STREAMABLE`.
3. Pilot: одна точка + owner, затем manager, затем все.
4. Enable L2 only after 2 weeks green metrics; L3 per domain after owner sign-off.
5. Kill switch: `AI_KILL_SWITCH=1` отключает tools/chat/voice/MCP, не ломая админку.

### Rollback
- миграции обратимые/rollback SQL;
- feature flags default off;
- старые endpoints оставить read-only на период миграции, затем удалить;
- при инциденте: отключить флаг, остановить STT worker, отозвать токены, откатить последние proposals по undo/audit.

### Риски
- утечка данных через tools -> mitigate Phase0/1 tests;
- расход токенов -> Phase2 quotas/cost + alerts;
- голос: приватность/нагрузка -> local worker, retention, limits, fallback;
- GigaAM лицензия/качество на доменных терминах -> legal/benchmark gate;
- MCP-совместимость -> official SDK + Inspector;
- proposals stale/race -> hash + transaction + idempotency;
- external MCP -> allowlist/SBOM.

---

## 12. Definition of Done

- Все G-01 - G-54 имеют подтверждённый тест/acceptance.
- Ни один MCP/token/tool не нарушает store isolation.
- Все P0/P1 security тесты зелёные.
- Rate limit/quotas/token cost работают и отображаются.
- Голос: GigaAM v3 E2E-RNN-T основной, fallback faster-whisper, глобальный UI, аудио удаляется, benchmarks пройдены.
- Proposal lifecycle: hash/expiry/idempotency/atomic approve/undo/audit.
- MCP соответствует выбранной версии протокола (protocol conformance).
- Golden/eval и red-team пройдены; CI gates настроены.
- Rollout pilot пройден; owner подписал включение L2/L3.
- Документация и план обновлены.

## 13. Открытые решения владельца

1. Какой порог автономности L3 разрешить и для каких действий/сумм.
2. Разрешён ли внешний STT fallback (какой провайдер/страна/данные).
3. Утверждённые дневные/месячные лимиты токенов и рублей.
4. Лицензия/веса GigaAM v3 E2E-RNN-T и разрешение на их деплой.
5. Нужен ли TTS-ответ голосом или пока только голосовой ввод.
