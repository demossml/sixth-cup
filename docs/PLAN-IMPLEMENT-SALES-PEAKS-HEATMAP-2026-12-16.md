# План внедрения исследования «Пики продаж по дням недели»

Дата: 2026-12-16
Основание: `docs/RESEARCH-COMPETITORS-SALES-PEAK-HEATMAP-2026-12-16.md`

Статус: план; код пока не менялся.

## 1. Цель

Внедрить в админке полноценный раздел **«Пики продаж»**, который позволяет:

- видеть теплокарту **дни недели × часы**;
- переключаться на **30-минутные интервалы**;
- смотреть **среднее на одну дату** дня недели, сумму и количество дат в выборке;
- кликнуть на день недели и увидеть **все даты** этого дня недели;
- кликнуть на дату и увидеть **почасовой график, топ товаров, сотрудников/смены**;
- кликнуть на час/слот и увидеть даты и значения;
- видеть **пики, спады и окна для перерывов**;
- видеть сравнение:
  - рекомендовано сотрудников / запланировано / не хватает;
  - фактические смены из табеля;
- видеть **сравнение недель** и **прогноз следующей недели**;
- выгрузить CSV и распечатать;
- работать на мобильном.

## 2. Источники данных

### Evotor / наши продажи
- `sales_receipts`:
  - `closed_at` - время закрытия чека;
  - `local_day`, `local_dow`, `local_hour`;
  - `net_kop` - выручка;
  - `type` - `SELL` / `PAYBACK`;
  - `qty`, `cups`, `card_id`.
- `sales_lines`:
  - `doc_id`, `store_uuid`;
  - `product_id`, `name_snapshot`;
  - `qty`, `sum_kopecks`.
- `evotor_stores` и `stores`:
  - `timezone`, `hours_json` / `open_time`, `close_time`;
  - `day_start_hour` из настроек аналитики;
  - `min_staff_open`, `capacity_per_hour`.
- `staff_schedule_days` / `staff_store_links` / `staff_members` - кто и когда запланирован.
- `staff_schedule_templates` - шаблоны смен, если конкретный день не заполнен.

### Новые данные
Для 30-минутных слотов в `sales_receipts` не хватает минут.

Добавить миграцию `129_sales_receipts_local_minute.sql`:
```sql
ALTER TABLE sales_receipts ADD COLUMN local_minute INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_sales_receipts_peak_slot
  ON sales_receipts(store_uuid, local_dow, local_hour, local_minute);
```

Заполнение:
- при `ingestSalesDocument` считать `local_minute` из `closed_at` по `timezone` точки и `dayStartHour`;
- при backfill пересчитать `local_minute` для существующих `sales_receipts` по `closed_at` и настройкам точки;
- для старых строк без возможности пересчитать - `local_minute=0`, пометить coverage.

## 3. Backend API

### 3.1. `GET /api/admin/analytics/v2/peaks`

Назначение: основная матрица и инсайты по дням недели.

Query:
```text
preset=4w|8w|12w|month|custom
from=YYYY-MM-DD
to=YYYY-MM-DD
stores=uuid1,uuid2
metric=revenue|checks|avg_check|cups|repeat_visits
grain=hour|30m
mode=avg|sum
openOnly=0|1
```

Ответ:
```json
{
  "meta": {
    "timezone": "Europe/Kaliningrad",
    "range": { "from": "...", "to": "..." },
    "grain": "30m",
    "metric": "revenue",
    "mode": "avg",
    "openDays": 28,
    "smallSample": false,
    "capacityPerHour": 12,
    "minStaffOpen": 1
  },
  "matrix": [
    {
      "dow": 0,
      "slot": 12,
      "slotLabel": "12:00",
      "sumRevenueKop": 123400,
      "avgRevenueKop": 12340,
      "sumChecks": 42,
      "avgChecks": 4.2,
      "avgCheckKop": 2938,
      "cups": 9,
      "occurrences": 4,
      "peakRank": 1,
      "isPeak": true,
      "lowRank": null
    }
  ],
  "weekdays": [
    {
      "dow": 0,
      "label": "Пн",
      "occurrences": 4,
      "avgRevenueKop": 54000,
      "avgChecks": 21,
      "avgCheckKop": 2571,
      "peakSlots": ["08:30", "13:00", "17:30"],
      "lowWindows": [
        { "fromSlot": 22, "toSlot": 24, "label": "11:00-12:00", "loadPct": 22 }
      ],
      "recommendedBreaks": [
        {
          "fromSlot": 22,
          "toSlot": 24,
          "label": "11:00-12:00",
          "durationMin": 60,
          "reason": "низкая средняя нагрузка",
          "scheduledStaff": 3,
          "recommendedStaff": 1
        }
      ],
      "dates": [
        {
          "date": "2026-12-08",
          "revenueKop": 56000,
          "checks": 22,
          "avgCheckKop": 2545,
          "peakSlot": "13:00",
          "deviationPct": 3.7
        }
      ],
      "forecastNextWeek": {
        "date": "2026-12-22",
        "avgRevenueKop": 55200,
        "avgChecks": 21,
        "confidence": "medium"
      }
    }
  ],
  "staffing": [
    {
      "dow": 0,
      "slot": 24,
      "recommendedStaff": 3,
      "scheduledStaff": 2,
      "gap": -1,
      "hasSchedule": true
    }
  ]
}
```

### 3.2. `GET /api/admin/analytics/v2/peaks/day`

Query:
```text
date=YYYY-MM-DD
stores=...
grain=hour|30m
```

Возвращает:
- почасовой/30-минутный ряд за конкретную дату;
- выручку, чеки, средний чек, чашки;
- топ товаров за день (`sales_lines`);
- смены/сотрудников из табеля;
- рекомендованные перерывы;
- сравнение с средней вилкой этого дня недели.

### 3.3. `GET /api/admin/analytics/v2/peaks/cell`

Query:
```text
dow=0..6
slot=0..47
stores=...
```

Возвращает:
- значения по всем датам этого дня недели/слота;
- даты, где был пик;
- среднее, максимум, минимум;
- топ товаров в этом слоте (если есть данные).

## 4. Формулы

### 4.1. Базовая матрица
Для клетки `(dow, slot)`:
```text
sumRevenue = SUM(net_kop по выручке)
sumChecks  = COUNT(SELL-чеков)
occurrences = COUNT(DISTINCT local_day), где точка была открыта и есть данные
avgRevenue = sumRevenue / occurrences
avgChecks  = sumChecks / occurrences
avgCheck   = avgRevenue / avgChecks
```
Если `occurrences = 0` - клетка пустая, не 0.

### 4.2. Открытые дни
- Если есть `hours_json`/`open_time-close_time`: `openOnly=1` исключает закрытые часы/дни.
- Если расписание точки неизвестно: `occurrences` = количество дат с продажами; в `meta` показывать источник.

### 4.3. Пики
- Для каждого дня недели сортировать слоты по выбранной метрике (`avg` или `sum`);
- `peakSlots` - топ-3 слота с ненулевой нагрузкой;
- `isPeak` - слот входит в топ-3 по дню недели или превышает средний уровень дня на заданный порог (например, >= 150% среднего);
- в UI подсвечивать пики и показывать ранг.

### 4.4. Спады и перерывы
- для каждого дня недели считать скользящее среднее по окнам 30/45/60 минут;
- окно-кандидат: нагрузка <= 60% среднего по дню и не пересекается с пиками;
- перерыв не предлагать, если расчётное число сотрудников в окне <= `minStaffOpen`;
- показывать `scheduledStaff` из табеля, если график есть;
- перерывы - только рекомендация, без автозаписи в табель.

### 4.5. Сотрудники
```text
recommendedStaff(dow, slot) =
  max(minStaffOpen, ceil(avgChecks(dow, slot) / capacityPerHour * grainHours))
grainHours = 1 для hour, 0.5 для 30m
gap = recommendedStaff - scheduledStaff
```
- `scheduledStaff` считать по `staff_schedule_days` и `staff_store_links` для точки и дня недели;
- если графика нет - `scheduledStaff=null`, `hasSchedule=false`.

### 4.6. Сравнение недель и прогноз
- сравнение: текущая неделя / среднее 4 недель / прошлая неделя;
- прогноз следующей недели:
  - базовая модель: среднее за 4 последних одинаковых дня недели;
  - тренд: разница между последними 2 и предыдущими 2 неделями (опционально);
  - `confidence`: `low` если < 2 дат, `medium` если 2-3, `high` если >= 4.

### 4.7. Repeat visits
- считать по `sales_receipts.card_id`: повторный визит - чек с картой, у которой был предыдущий чек в базе;
- если карт нет - метрика пустая, не 0.

## 5. Backend implementation

1. Миграция `129`: `local_minute`, индекс.
2. Обновить `ingestSalesDocument` и `salesLines`/cash ingest:
   - писать `local_minute`;
   - при необходимости пересчитать existing rows.
3. Новый модуль `backend/src/modules/admin/analyticsV2/peaks.ts`:
   - `buildPeaksMatrix`;
   - `getWeekdayDates`;
   - `getDayDetail`;
   - `getCellDetail`;
   - `detectPeaksAndLowWindows`;
   - `recommendBreaks`;
   - `scheduleByWeekdaySlot`;
   - `forecastNextWeek`.
4. Роуты в `analyticsV2/routes.ts`:
   - `/peaks`;
   - `/peaks/day`;
   - `/peaks/cell`.
5. Использовать существующие:
   - `getStaffCapacity`, `getMinStaffOpen`;
   - `storeClause`, `ctx.range`;
   - `staff_schedule_days`, `store_week_hours`;
   - `sales_lines` для топ-товаров.
6. Кэширование:
   - не обязательно на первом этапе;
   - допускается кэш на 30-60 секунд для тяжёлых периодов;
   - SQL должен использовать индексы `closed_at`, `(store_uuid, local_dow, local_hour, local_minute)`.
7. Ограничения:
   - не смешивать `sum` и `avg`;
   - делить на `occurrences` по дню недели, а не по всем дням периода;
   - пустые дни/закрытые часы не считать нулевой нагрузкой, если `openOnly`.

## 6. Frontend

### 6.1. Новая вкладка «Пики»
Добавить вкладку `Пики` в `Analytics2`:
- URL: `/analytics?tab=peaks` (или существующий alias);
- таб доступен на desktop и mobile;
- state фильтров в URL.

### 6.2. Верхняя панель
- точка / точки;
- период: `4 недели`, `8 недель`, `12 недель`, `месяц`, `произвольный`;
- метрика: `Выручка`, `Чеки`, `Средний чек`, `Чашки`, `Повторные визиты`;
- агрегация: `Среднее на день недели` / `Сумма`;
- гранулярность: `Час` / `30 минут`;
- `Только часы работы`.

### 6.3. Теплокарта
- 7 строк (Пн-Вс) × 24/48 столбцов;
- цвет от светлого к тёмному;
- топ-пики подсвечены маркером/рамкой;
- hover:
  - день недели;
  - слот;
  - метрика (среднее и сумма);
  - количество дат;
  - средний чек;
  - рекомендовано / запланировано сотрудников.
- клик по клетке -> панель `peaks/cell`;
- клик по строке дня недели -> панель дат `weekdays[].dates`.

### 6.4. Таблица инсайтов под теплокартой
Колонки:
- день недели;
- дат в выборке;
- средняя выручка/чеки;
- топ-3 пика;
- окна спада;
- рекомендованные перерывы;
- рекомендовано/запланировано/не хватает;
- прогноз следующей недели;
- кнопка «Открыть даты».

### 6.5. Панель дат дня недели
При клике на строку:
- список дат;
- выручка, чеки, средний чек, час пика, отклонение от среднего;
- сортировка по дате/выручке/отклонению;
- клик по дате -> `peaks/day`.

### 6.6. День детально
- почасовой/30-минутный барный график;
- таблица часов;
- топ товаров;
- смены/сотрудники;
- рекомендованные перерывы;
- кнопка «Открыть табель».

### 6.7. Мобильный режим
- селектор дня недели (чипы Пн-Вс);
- список слотов с метриками и подсветкой пиков;
- список дат;
- раскрытие деталей по тапу;
- без горизонтального скролла 7×24.

### 6.8. Экспорт
- CSV матрицы: день, слот, сумма, среднее, чеки, средний чек, occurrences, peak;
- CSV дат дня недели;
- печать/PDF текущего экрана.

## 7. Тесты и приёмка

### Backend
- корректное среднее по `occurrences` (например, 3 понедельника, не делить на 30 дней);
- пики и спады;
- 30-минутные слоты (0-47), границы часа;
- закрытые часы/дни;
- несколько точек;
- малая выборка (`occurrences < 4`) - предупреждение;
- repeat visits;
- recommendedStaff и scheduledStaff/gap;
- break windows не попадают в пик и не нарушают minStaffOpen;
- прогноз следующей недели;
- права доступа/read-only;
- 200k чеков - запрос не дольше допустимого SLA;
- миграция/backfill `local_minute`.

### Frontend
- фильтры меняют матрицу;
- переключение `час/30m`, `avg/sum`, метрики;
- клик по дню недели открывает даты;
- клик по дате открывает день;
- клик по клетке открывает даты/детали;
- мобильный вид;
- CSV/печать;
- состояния loading/error/empty/малая выборка.

### Живая проверка
- на реальных данных Багратиона/других точек;
- сверить суммы по дням недели с `sales_receipts`;
- проверить, что пики совпадают с фактическими часами;
- проверить, что перерывы не предлагаются в пик.

## 8. Этапы внедрения

### Этап 1. Данные и API
1. Миграция `local_minute`.
2. `peaks.ts` и API `/peaks`, `/peaks/day`, `/peaks/cell`.
3. Тесты backend.

### Этап 2. Базовый UI
1. Вкладка «Пики».
2. Фильтры.
3. Теплокарта 7×24.
4. Таблица инсайтов.
5. CSV.

### Этап 3. Детализация и перерывы
1. Клик по дню недели -> даты.
2. Клик по дате -> день, товары, сотрудники.
3. Клик по клетке -> даты/значения.
4. Сравнение с табелем и рекомендации перерывов.
5. Мобильный режим.

### Этап 4. 30 минут, сравнение и прогноз
1. Переключатель `30m`.
2. Сравнение недель.
3. Прогноз следующей недели.
4. Repeat visits.
5. Финальные тесты и живая проверка.

## 9. Что не делаем
- Не автоматически меняем график смен без подтверждения владельца.
- Не используем Evotor `cost_price` и не смешиваем это с себестоимостью.
- Не делаем ML-прогноз на первом этапе: только прозрачный baseline по 4 неделям.
