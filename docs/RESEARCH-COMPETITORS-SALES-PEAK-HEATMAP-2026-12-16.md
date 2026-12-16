# Исследование: как конкуренты показывают пики продаж по дням недели и часам

Дата: 2026-12-16
Цель: понять, как сделать «суперформативный» график пиков продаж по дням недели для корректировки перерывов и графика сотрудников.

## 1. Что смотрят конкуренты

### 1.1. Lightspeed Restaurant (K-Series) - Hourly Performance
Источник: https://k-series-support.lightspeedhq.com/hc/en-us/articles/4403164138651-Hourly-Performance

Что делает:
- отдельный отчёт **Hourly Performance**;
- **теплокарта**: дни недели по одной оси, время по другой;
- клетка = **30-минутный интервал**;
- при наведении на клетку показывает **среднюю выручку** за этот интервал;
- можно менять период через календарь;
- описание прямо говорит: «compare different days of the week, and get an idea of how to staff your location in advance».

Что важно взять:
- 7 дней недели × часы;
- **среднее по встречам дня недели**, а не просто сумма за период;
- 30-минутная гранулярность для точной расстановки перерывов;
- hover с показателями;
- связь с планированием персонала.

### 1.2. Lightspeed Advanced Insights - Time of day
Источник: https://k-series-support.lightspeedhq.com/hc/en-us/articles/7340297845147-Time-of-day-report

Что делает:
- график продаж по времени суток в разрезе недели;
- фильтр по точке или «All locations»;
- по умолчанию последние 28 дней;
- при наведении показывает:
  - Average net sales;
  - Average transactions;
  - Average sale;
  - Repeat visits;
- цель - «identify busiest times of the day so you can schedule staff accordingly» и «avoid overstaffing/understaffing».

Что важно взять:
- несколько метрик в одной точке: выручка, чеки, средний чек, повторные визиты;
- дефолтный период ~4 недели;
- сравнение нескольких точек;
- акцент на «busiest times for staffing».

### 1.3. Toast - отчёты Labor / Hourly Sales
Источники:
- https://support.toasttab.com/en/article/Labor-Reports-Overview
- https://support.toasttab.com/en/article/Reporting-Best-Practices-Weekly-Monthly-Quarterly-Reports
- https://support.toasttab.com/en/article/Getting-Started-with-Analytics-and-Reports

Что есть:
- **Hourly Sales** report;
- **Labor Cost Breakdown** по часам;
- **Sales per Labor Hour** (выручка на отработанный час);
- отдельные отчёты по загруженности часов и labor cost;
- связка продаж и labor для планирования смен.

Что важно взять:
- нашу теплокарту соединить с Labor/Staff:
  - продажи в час;
  - чеки в час;
  - рекомендация числа сотрудников;
  - фактическое число сотрудников в смене;
  - gap (недостаток/избыток);
- показывать не только «когда пик», но и «сколько людей нужно».

### 1.4. Square Dashboard - Sales Trends / Reports
Источники:
- https://squareup.com/help/us/en/article/5381-in-app-summaries-and-reports
- https://community.squareup.com/t5/Online-Store/Can-you-create-a-sales-report-by-day-of-the-week/m-p/807034

Что есть:
- Sales Summary и Sales Trends;
- суммирование по часу/дню/неделе/месяцу;
- графики Line или Bar;
- выбор периода;
- встроенного отдельного отчёта по дню недели за произвольный период нет (пользователи часто делают это через выгрузку/сторонние дашборды).

Что важно взять:
- быстрый переключатель гранулярности;
- простота: линия/бар/теплокарта;
- возможность выгрузить CSV;
- дать то, чего нет у Square из коробки - нормальный разрез по дням недели и датам.

### 1.5. 7shifts / Deputy / Homebase - прогноз спроса и график
Источники:
- https://www.7shifts.com/blog/restaurant-sales-per-labor-hour-splh/
- https://www.7shifts.com/blog/best-practices-for-restaurant-scheduling/
- https://www.7shifts.com/blog/multi-location-restaurant-forecasting/
- https://www.deputy.com/features/demand-forecasting/6-factors-that-affect-hospitality-and-restaurant-staffing
- https://www.joinhomebase.com/blog/restaurant-forecasting

Что делают:
- подключают POS и строят прогноз продаж по часам/дням;
- считают **Sales per Labor Hour** = Total Sales / Total Labor Hours;
- строят график под спрос, а не по привычке;
- учитывают labor compliance/перерывы;
- показывают прогноз продаж и labor cost рядом со сменами.

Что важно взять:
- пики должны быть не «графиком ради графика», а основой для:
  - количества сотрудников в час;
  - времени перерывов;
  - времени открытия/закрытия;
  - сравнения план/факт.

## 2. Что уже есть у нас

### Backend
`backend/src/modules/admin/analyticsV2/reports.ts`:
- `heatmap(db, ctx)`:
  - `GROUP BY local_dow, local_hour`;
  - возвращает `SUM(net_kop)` и `SUM(checks)`;
  - **не считает среднее на один день недели**;
  - **не возвращает количество дат/недель**;
  - **нет 30-минутной детализации**;
  - **нет пиков/спадов и рекомендованных перерывов**.

`backend/src/modules/admin/analyticsV2/hourly.ts`:
- `hourlyDemand`:
  - агрегирует все дни периода в 24 часа;
  - `peakHours` - топ-3 часа;
  - `idleHours` - топ-3 «пустых» часа;
  - `staffing` считает среднее число чеков в час на `coverageDays` по всем дням, без разреза по дню недели;
  - нет перерывов и нет «окон для перерыва».

`backend/src/modules/admin/analyticsV2/staffing.ts`:
- рекомендация staff по часам, но без выбора дня недели и без break-планирования.

### Frontend
`frontend-admin/src/analytics2/Analytics2.tsx`:
- «Теплокарта: дни и часы» - ECharts-график;
- таблица-фолбэк: `День / Час / Выручка`;
- фильтры периода/точки есть;
- **нельзя нажать на день недели и увидеть список дат**;
- **нельзя нажать на час и увидеть, в какие даты был пик**;
- **нет рекомендованных перерывов и сравнения с графиком смен**.

## 3. Как нужно сделать у нас

### 3.1. Основной экран «Пики продаж»

Название: **«Пики продаж по дням недели»**.

Структура:
1. Верхние фильтры:
   - точка;
   - период: `4 недели`, `8 недель`, `12 недель`, `месяц`, `произвольный`;
   - метрика: `Выручка`, `Чеки`, `Средний чек`, `Чашки`;
   - режим: `Среднее на день недели` / `Сумма`;
   - чекбокс `Показать только часы работы`.
2. Теплокарта:
   - строки: `Пн ... Вс`;
   - столбцы: `00 ... 23` (в перспективе 30-минутные слоты);
   - клетка: средняя выручка/чеки на одну дату этого дня недели;
   - цвет: от светлого к тёмному, топ-пики выделены;
   - hover: день, час, среднее, сумма, количество дат, средний чек, max/min.
3. Под теплокартой - **таблица инсайтов по дням недели**:
   - день недели;
   - сколько дат в выборке;
   - средняя выручка дня;
   - лучший час (пик);
   - 2-й и 3-й пики;
   - окна спада (кандидаты на перерыв);
   - рекомендация по числу сотрудников;
   - фактически запланировано (из табеля);
   - отклонение.

### 3.2. Клик по дню недели
Открывается панель:
- список всех дат этого дня недели за период;
- для каждой даты:
  - дата;
  - выручка;
  - чеки;
  - средний чек;
  - час пика;
  - отклонение от среднего по этому дню недели;
- клик по дате:
  - почасовой график за этот день;
  - чеки/выручка по часам;
  - топ товаров за день;
  - фактические сотрудники/смены;
  - рекомендованные перерывы.

### 3.3. Клик по часу/клетке
Показывать:
- в какие даты этот час был самым сильным;
- среднюю и максимальную выручку;
- средние чеки;
- средний чек;
- сравнение с соседними часами;
- топ товаров в этот час (если есть данные).

### 3.4. Перерывы и график
На основе клеток и табеля:
- пики: часы с максимальной средней нагрузкой;
- спады: окна 30/60 минут, где нагрузка ниже средней и это не пик;
- предлагать перерыв:
  - не в пиковый час;
  - в окно спада;
  - с учётом минимального числа сотрудников;
  - длительность 30/45/60 минут;
- показывать:
  - `Рекомендовано сотрудников: N`;
  - `Запланировано: M`;
  - `Не хватает: N-M`;
  - `Окна для перерывов: 11:00–11:30, 15:00–16:00`;
- не автоматически менять табель, а показывать рекомендацию и кнопку «Применить»/«Открыть табель» (решение владельца).

### 3.5. Формулы
Для клетки `(день недели, час)`:
```text
avgRevenue = SUM(выручка за этот день недели и час) / COUNT(DISTINCT дата)
avgChecks  = SUM(чеков) / COUNT(DISTINCT дата)
avgCheck   = avgRevenue / avgChecks
```
Важно:
- делить на количество **дат этого дня недели** в периоде, а не на общее число дней;
- показывать `occurrences`, чтобы было видно, на скольких датах основан средний;
- при малой выборке (< 4 дат) помечать «мало данных»;
- если точка была закрыта - не считать этот день как рабочий (или показывать отдельно).

## 4. Что взять у конкурентов в итоге
| Что берем | У кого подсмотрено | Как у нас |
|---|---|---|
| Теплокарта 7 дней × часы | Lightspeed Hourly Performance | Да, с переключателем метрик |
| Среднее по встречам дня недели | Lightspeed | Да, `occurrences` + avg |
| 30-минутные слоты | Lightspeed | Этап 2 после добавления минутных бакетов |
| Несколько метрик (выручка/чеки/средний чек) | Lightspeed Time of day, Toast | Да |
| 28 дней по умолчанию | Lightspeed Time of day | Да, пресет `4 недели` |
| Sales per labor hour / staff gap | Toast, 7shifts | Да, связка с табелем |
| Прогноз/рекомендация перерывов | 7shifts/Deputy/Homebase | Да, окна спада и рекомендации |
| Drill-down по дню недели и датам | нет у Square из коробки; сильная сторона Lightspeed | Да, наша дифференциация |
| Экспорт CSV | Square/Toast | Да |

## 5. Что нужно будет добавить в продукт
1. Backend:
   - расширить `/analytics/v2/heatmap`:
     - `occurrences`;
     - `avgRevenue`;
     - `avgChecks`;
     - `avgCheck`;
     - `peakRank`;
     - `dates`/`byWeekday`.
   - новый endpoint `/analytics/v2/peaks`:
     - матрица день недели × час;
     - список дат по дню недели;
     - список дат по часу;
     - окна спада и рекомендации перерывов;
   - учитывать store hours и табель.
2. Frontend:
   - новая вкладка/блок **«Пики продаж»** в аналитике;
   - теплокарта + таблица инсайтов;
   - клик по дню недели -> даты;
   - клик по часу -> даты/детали;
   - мобильный режим: выбор дня недели + список часов;
   - CSV/печать.
3. Позже:
   - 30-минутные интервалы (нужны `local_minute`/полный `closed_at`);
   - авто-подсказки перерывов и сравнение с графиком смен;
   - сравнение недель и прогноз следующей недели.

## 6. Источники
- Lightspeed Hourly Performance: https://k-series-support.lightspeedhq.com/hc/en-us/articles/4403164138651-Hourly-Performance
- Lightspeed Time of day: https://k-series-support.lightspeedhq.com/hc/en-us/articles/7340297845147-Time-of-day-report
- Toast Labor Reports: https://support.toasttab.com/en/article/Labor-Reports-Overview
- Toast Reporting Best Practices: https://support.toasttab.com/en/article/Reporting-Best-Practices-Weekly-Monthly-Quarterly-Reports
- Square Sales reports: https://squareup.com/help/us/en/article/5381-in-app-summaries-and-reports
- 7shifts SPLH: https://www.7shifts.com/blog/restaurant-sales-per-labor-hour-splh/
- 7shifts scheduling: https://www.7shifts.com/blog/best-practices-for-restaurant-scheduling/
- Deputy demand forecasting: https://www.deputy.com/features/demand-forecasting/6-factors-that-affect-hospitality-and-restaurant-staffing
- Homebase forecasting: https://www.joinhomebase.com/blog/restaurant-forecasting
