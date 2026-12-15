# Спецификация закрытия табеля, проводки и исправлений

Дата: 2026-12-15
Основание: `RESEARCH-TIMESHEET-UX.md`, `TIMESHEET-EVOTOR-DATA-MAP.md`, `TIMESHEET-UX-SPEC.md`, текущие миграции 112/113.

## 1. Что означает «закрыть табель» и «ушёл в проводку»

В 6.7 нужно различать три вещи, которые конкуренты тоже разделяют (Connecteam, ClickTime, Deputy):

1. **Закрытие периода (lock/close)** — документ зафиксирован: создаётся неизменяемый снимок плана/эффективного факта/ставок/сумм, редактирование запрещено на backend и в UI.
2. **Проводка (posting)** — сформирована запись в локальном реестре проводок и/или файл выгрузки для бухгалтерии/1С. Проводка ссылается на снимок и сумму; после проводки изменения запрещены.
3. **Reopen/исправление** — отдельное привилегированное действие с причиной, подтверждением, новой ревизией и аудитом. Для уже проведённого периода — либо owner-reopen с reversing-проводкой, либо корректирующий документ следующего периода (рекомендуется как основной путь).

### Рекомендуемая модель для 6.7
- Рабочий табель ведётся в `draft` (можно редактировать).
- Перед закрытием выполняется preflight-проверка.
- **Полумесяцы 1–15 и 16–конец месяца** используются для выплаты зарплаты: каждый может быть закрыт/проведён отдельно (как pay period в Connecteam/When I Work).
- **Месяц** можно закрыть как итоговый документ табеля (после закрытия обоих полумесяцев или по решению owner). Месячный close создаёт финальный снимок и итоговую проводку/выгрузку.
- Если владелец хочет один месячный close после выплаты — это настраиваемый режим; модель данных поддерживает оба уровня.
- Проводка = запись в `payroll_postings` + сгенерированный неизменяемый экспорт (XLSX/CSV/Т-13-совместимый). Прямая интеграция с 1С — отдельный коннектор после согласования формата; research-вывод: сначала надёжный ledger + экспорт, затем API 1С.

## 2. Состояния периода (state machine)

```
draft ──(close: preflight ok)──▶ closed ──(post)──▶ posted
  ▲                                  │                 │
  │                                  │ reopen (owner,  │ reopen posted
  │                                  │ reason, 2FA)    │ (owner, reason, 2FA,
  └────────── reopened ◀─────────────┘                 │ reversal posting)
                                                        ▼
                                                     reversed
```

Уточнение:
- `draft`: разрешены план, overrides, ставки, шаблоны; автосохранение.
- `closed`: снимок создан; любые изменения (план/факт/ставка/overrides) запрещены `423/409`; UI показывает замок и баннер.
- `posted`: есть запись проводки/выгрузки; изменение невозможно; для исправления:
  - основной путь — корректирующий документ следующего периода (adjustment) с ссылкой на исходный;
  - либо `reopen posted` только owner/payroll_manager с повышенным подтверждением, создаёт reversing posting, новую ревизию и audit.
- `reopened`: технически = новый `draft` с `revision+1`, но сохраняет связь с предыдущим снимком; предыдущие снимки и проводки не удаляются.
- `reversed`: проводка отменена/заменена корректирующей; исходные данные остаются в истории.

## 3. Preflight-проверки перед закрытием

### Блокеры (нельзя закрыть без устранения)
- есть незакрытые/битые смены Эвтор в периоде, требующие решения (открытая смена на прошлом дне без закрытия и без ручного решения);
- отсутствуют ставки у сотрудников, у которых есть эффективные часы (`rate_missing`);
- есть ручные корректировки без причины/автора (валидация API не пропустит, но проверить);
- есть ячейки с ошибкой валидации (время вне диапазона, отрицательные/сверхдлинные смены);
- есть незакрытые расхождения, отмеченные как обязательные к решению (настраиваемо: absent/replacement/unscheduled/off_but_worked без комментария);
- период уже закрыт/проведён (кроме reopen).

### Предупреждения (можно закрыть с подтверждением `acceptWarnings`)
- расхождения план/факт без комментария;
- сотрудник работал без плана / план без факта (если это допустимо);
- ручные часы/переопределения;
- неполные дни;
- перерывы без завершения;
- сотрудник в архиве/несколько точек;
- нулевые часы при плане.

UI показывает список с ссылками на конкретные ячейки/дни; чекбокс «Понимаю, закрыть с предупреждениями»; блокеры не дают нажать кнопку.

## 4. Модель данных (предложение миграции 114)

```sql
CREATE TABLE IF NOT EXISTS timesheet_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  period_key TEXT NOT NULL,          -- 2026-12-1 | 2026-12-2 | 2026-12
  kind TEXT NOT NULL,                -- half_1 | half_2 | month
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft', -- draft | closed | posted | reopened | reversed
  revision INTEGER NOT NULL DEFAULT 0,
  closed_at INTEGER,
  closed_by TEXT,
  posted_at INTEGER,
  posted_by TEXT,
  current_snapshot_id INTEGER,
  updated_at INTEGER NOT NULL,
  UNIQUE(store_uuid, period_key)
);

CREATE TABLE IF NOT EXISTS timesheet_period_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period_id INTEGER NOT NULL REFERENCES timesheet_periods(id),
  revision INTEGER NOT NULL,
  payload_json TEXT NOT NULL,        -- план/факт/ставки/итоги/сотрудники/дни/аудит
  payload_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payroll_postings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period_id INTEGER NOT NULL REFERENCES timesheet_periods(id),
  snapshot_id INTEGER NOT NULL REFERENCES timesheet_period_snapshots(id),
  store_uuid TEXT NOT NULL,
  period_key TEXT NOT NULL,
  amount_kop INTEGER,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | posted | failed | reversed
  export_format TEXT,                -- xlsx | csv | t13 | json
  export_path TEXT,
  external_ref TEXT,                 -- id документа в 1С/бухгалтерии
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL,
  posted_at INTEGER,
  reversed_by INTEGER,
  note TEXT
);

CREATE TABLE IF NOT EXISTS timesheet_audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  store_uuid TEXT NOT NULL,
  period_key TEXT,
  entity_type TEXT NOT NULL,         -- schedule | override | rate | period | posting
  entity_id TEXT,
  action TEXT NOT NULL,              -- create | update | delete | close | post | reopen | reverse | acknowledge_warning
  before_json TEXT,
  after_json TEXT,
  reason TEXT,
  actor TEXT NOT NULL,
  actor_role TEXT,
  revision INTEGER,
  created_at INTEGER NOT NULL
);
```

Дополнительно:
- `staff_store_links(staff_id, store_uuid)` — для сотрудников Эвтор с несколькими магазинами (`stores[]`).
- `timesheet_periods` может ссылаться на существующие `staff_schedule_days`, `timesheet_actual_overrides`, `staff_pay_rates`, `staff_breaks`; они не удаляются при закрытии.
- `timesheet_period_snapshots.payload_json`: сотрудники (id/uuid/имя/роль/точка), по дням plan/raw/effective/override, plan/effective minutes, ставки по дням, суммы, расхождения, preflight warnings, версия.

## 5. Права и роли

| Действие | owner | manager | accountant/viewer | barista |
|---|---|---|---|---|
| Смотреть табель | да | да | да | нет (касса только свой) |
| Править draft-план/overrides | да | да | нет | нет |
| Закрыть период / approve | да | да (если разрешено) | нет | нет |
| Провести / экспортировать | да | по праву payroll | да (только чтение/экспорт) | нет |
| Reopen closed | да | только с отдельным правом | нет | нет |
| Reopen posted / reversing | только owner + 2FA | нет | нет | нет |
| Смотреть аудит/историю | да | да | да | нет |

Рекомендация из исследования (Connecteam/ClickTime): отдельные права `approve`, `reopen`, `payroll_manager`; не смешивать. Владелец может запретить self-approval, если сам является сотрудником.

## 6. Reopen и исправление после закрытия/проводки

### Сценарий A. Период закрыт, но ещё не проведён (`closed`)
1. Пользователь с правом reopen нажимает «Открыть для исправления».
2. Диалог: период, сумма/часы, предупреждение «изменения будут зафиксированы в истории».
3. Обязательное поле «Причина» (min 10 символов), подтверждение вводом периода или чекбоксом, при наличии 2FA — повторная аутентификация.
4. Backend: `revision += 1`, `status='draft'`, предыдущий snapshot сохраняется, запись в `timesheet_audit_log` (`reopen`), возвращается draft.
5. UI: баннер «Ревизия N · ранее закрыт», история/дифф доступны.

### Сценарий B. Период проведён (`posted`)
- **Основной путь:** «Создать корректировку» → формируется adjustment-документ следующего периода/текущего открытого периода со ссылкой на исходную проводку; исходный posted не меняется.
- **Owner-only исключение:** «Открыть проведённый период» → причина, 2FA, подтверждение суммы/периода → создаётся reversing posting, новый snapshot/revision, статус `reopened`/`draft`; при повторном проведении создаётся новая проводка со ссылкой на reversal. Всё в аудите.
- UI не позволяет сделать это случайно: кнопка спрятана в меню «Ещё»/«История», требует прав и подтверждений.

### Сценарий C. Массовые изменения после reopen
- После reopen любые правки снова идут через undo/autosave; при повторном закрытии preflight выполняется заново; новая ревизия и новый snapshot.
- Старые snapshot/постings никогда не перезаписываются; в истории видно «ревизия 1 → ревизия 2», diff.

## 7. Проводка и выгрузка

1. `close` создаёт snapshot и запись периода `closed`.
2. `post` (или «Закрыть и провести») создаёт `payroll_postings` со ссылкой на snapshot, суммой и экспортом.
3. Форматы экспорта:
   - XLSX: лист «Табель» (сотрудники × дни, коды/часы), лист «Зарплата» (ставки, суммы, периоды), лист «Корректировки/аудит»;
   - CSV/TSV для бухгалтерии;
   - Т-13-совместимый печатный вид (коды Я/В/ОТ/Б/Н/РВ, итоги) — как опция, не обязательный внутренний формат;
   - JSON/ledger API для будущей интеграции с 1С.
4. Прямая запись в 1С:
   - исследование показало, что формат зависит от конфигурации (ЗУП/Бухгалтерия/УНФ) и версии;
   - рекомендуется сначала реализовать внутренний ledger + выгрузку XLSX/CSV, затем отдельный коннектор 1С (EnterpriseData/HTTP-сервис) с идемпотентным `external_ref`.
5. `external_ref` заполняется после успешного импорта в бухгалтерию; повторная проводка с тем же `external_ref` идемпотентна.

## 8. Аудит

Каждое изменение (create/update/delete плана, override, ставки, close, post, reopen, reverse, acknowledge) пишет строку:
`actor`, `actor_role`, `store_uuid`, `period_key`, `entity_type/id`, `action`, `before_json`, `after_json`, `reason`, `revision`, `created_at`.
UI: вкладка «История» у периода и у ячейки; diff before/after; фильтр по действиям; экспорт аудита для бухгалтера. Логи неизменяемы (append-only), закрытый период нельзя «очистить».

## 9. Backend API (ориентир)

### Админ
- `GET /api/admin/timesheet/periods?storeUuid=&year=` — список периодов/полумесяцев со статусами, прогрессом, блокерами.
- `GET /api/admin/timesheet` — существующая сетка + поле `period`/`locked`/`revision`.
- `POST /api/admin/timesheet/periods/close` `{storeUuid, periodKey, kind, acceptWarnings?: string[], confirmation?: string}`:
  - preflight; `409` с `{blockers:[], warnings:[]}`; иначе snapshot + `closed`.
- `POST /api/admin/timesheet/periods/post` `{periodId, format?}`:
  - требует `closed`/owner/право; создаёт posting + экспорт; `posted`.
- `POST /api/admin/timesheet/periods/reopen` `{periodId, reason, confirmation, otp?}`:
  - проверка прав/2FA; `revision+1`, audit; если posted — reversing posting.
- `GET /api/admin/timesheet/periods/:id/history` — аудит/diff/snapshots.
- `GET /api/admin/timesheet/periods/:id/export?format=xlsx|csv|t13` — только для closed/posted.
- Все мутирующие ручки плана/overrides/ставок проверяют lock по дате (`423` для closed/posted).
- Права: owner/manager/accountant/barista; middleware проверяет роль и действия.

### Ошибки/коды
- `409` с `code: 'preflight_blocked'`, `blockers`, `warnings`;
- `423` `code: 'period_locked'`, `periodKey`, `status`, `revision`;
- `403` `code: 'reopen_forbidden'` / `'role_forbidden'`;
- `400` `code: 'reason_required'`, `'confirmation_required'`.

## 10. Русский контекст и правовые заметки

- Учёт фактически отработанного времени обязателен (ТК РФ ст. 91); график - план, табель - учтённый факт.
- Т-12/Т-13 не обязательны буквально с 2013 года, но можно использовать или свою форму с обязательными реквизитами.
- Коды/статусы: внутри — `work/off/vacation/sick/...`; для экспорта/печати — маппинг на Я/01, В/26, ОТ/09, Б/19, Н/02, РВ/03, К/06 и т.д. при необходимости.
- Ночные/сменные/переработки/выходные/командировки/больничные — учитывать и показывать отдельно; не классифицировать отсутствие как прогул автоматически.
- После расчёта зарплаты исправление табеля требует основания, оценки зависимых начислений/удержаний и истории; после закрытия периода сохранять исходные данные и корректировки.
- Это техническая спецификация; юридические формулировки и формы согласовать с бухгалтером/кадровиком.

## 11. Критерии готовности

- Нельзя изменить закрытый период ни через UI, ни прямым API-запросом (423).
- Закрытие невозможно при блокерах; предупреждения требуют осознанного подтверждения.
- Есть snapshot, revision, posting, audit; старые версии доступны.
- Reopen closed/posted требует прав, причины, подтверждения/2FA; после reopen все изменения аудируются и создают новую ревизию.
- Экспорт закрытого периода воспроизводим и совпадает со snapshot.
- UI показывает статус периода/замок и объясняет, что делать; нет «тихих» изменений.
