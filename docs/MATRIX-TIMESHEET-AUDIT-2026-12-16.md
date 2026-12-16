# Матрица сценариев аудита табеля

Дата: 2026-12-16  
Обозначения: ✅ — подтверждено кодом/тестом; ⚠️ — частично/есть риск; ❌ — подтверждённый дефект; 📱 — требует проверки на APK/терминале.

| # | Сценарий | Статус | Комментарий / доказательство |
|---|---|---|---|
| 1 | План Владислав + касса Владислав | ✅ | `resolveDayEntries` matched; тест dayEntries |
| 2 | План Владислав + факт Иван (другой сотрудник) | ⚠️ | две строки + pending; но pending не блокирует закрытие/выплату (P0-1) |
| 3 | После утверждения замены | ⚠️ | approval API есть, тест есть; ShiftDrawer не показывает кнопку (P1-7) |
| 4 | Факт под другим логином -> Владислав | ⚠️ | override `worked_under_other_login`; DayPanel/Calendar badge; но `samePerson` по first name может склеить разных людей (P0-4) |
| 5 | План без факта | ✅ | plan_only; синий, «факта нет» |
| 6 | Факт без плана | ✅ | fact_only; зелёный, вне графика |
| 7 | Касса + ручной факт второго | ✅ | `manual_fact` сосуществует с кассовым; backend-тест multiple facts |
| 8 | Два ручных факта, удаление одного | ✅ | backend-тест: A/B manual_fact; delete B сохраняет A |
| 9 | Второй сотрудник 12-16 в день | ✅ | `POST /timesheet/day/employees`, тест A 09-18 + B 12-16 |
| 10 | Повторный тот же сотрудник | ✅ | 409 `staff_day_exists`, старая смена не перезаписана |
| 11 | Удаление плана при факте | ⚠️ | план удаляется, факт/override остаются; includeOverrides удаляет чужие overrides (P0-3) |
| 12 | Удаление в closed/posted | ⚠️ | reason/423; snapshot summary/payroll не согласованы полностью (P1-2/P1-3) |
| 13 | Ручная очистка месяца + история | ✅/⚠️ | endpoint и UI есть; token guard; при закрытом месяце нужна причина; snapshot summary риск |
| 14 | Закрытие 1-15 / 16-конец / месяц | ✅ | периоды/postings/month_summary; тесты periods |
| 15 | Повторная выплата | ✅ | `payroll_paid_days`, 409 guard; тест |
| 16 | Reopen половины | ✅ | reversal/инвалидация месяца; тест periods |
| 17 | Ставка/удержания | ✅ | тесты rate-deductions; закрытые периоды блокируют |
| 18 | Переименование сотрудника | ✅ | открытый месяц обновляет; closed snapshot сохраняет; тест directory-sync |
| 19 | APK from/to и month | 📱/⚠️ | оба формата поддерживаются; device route не фильтрует reconciliation по from/to (APK-7) |
| 20 | APK staffLinked=false / unpublished | 📱 | поля и сообщения есть; календарь пустой; нужен терминал |
| 21 | APK offline / 500 | 📱 | UI ошибок/повтор есть; проверить на терминале |
| 22 | 8 сотрудников/длинные имена | ✅/⚠️ | календарь показывает все, без ellipsis; проверить визуально на 1440/1280/375; Grid дубли plan/fact (P0-5) |
| 23 | 375px mobile | 📱/⚠️ | agenda-режим есть; нужен browser-скриншот |
| 24 | Нет токена Эвотора | ✅ | reset month 503 без удаления плана; тест |
| 25 | Закрытые периоды + удаление/ставка | ✅/⚠️ | 423/409 аудит; удаление locked snapshot summary риск |

## Итог
- P0: 5 находок (approval pending блокировка, approve validation, includeOverrides scope, samePerson namesakes, Grid resolver).
- P1 backend/admin: 10+ находок.
- APK: 10 находок, включая потерю минут в `dayText`, отсутствие approval/source/colors, `storeName/employeeName`, фильтр reconciliation, `scheduleStatus`.
- Требуется отдельная browser/терминальная проверка для пунктов 📱 и визуальных сценариев.
