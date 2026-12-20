<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": false` in the root `turbo.json` or `turbo.jsonc` to opt out; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->

## Связанный репозиторий: APK Эвотор

`/Users/dmitrijsuvalov/Documents/evotor-app` — отдельный git-репозиторий (`demossml/evotor-app`),
разрабатывается параллельно. Связь — только HTTP-контракт `/api/devices/*`, общих пакетов нет.

- Контракт кассы: `docs/DEVICE-CATALOG-API.md`, `docs/PRODUCT-CONFIGURATION-SCHEMES.md`,
  `docs/COMBOS.md`, `docs/BARISTA-QUEUE.md`; требования со стороны APK — `BACKEND-API.md` там же.
- `/api/devices/*` меняем **аддитивно**: старые APK на точках должны продолжать работать.
  Новая возможность включается флагом в `features.*`; версия кассы приходит в `X-App-Version-Code`.
- Порядок выкладки: backend первым, APK подхватывает в следующей сборке (не наоборот).
- Проверять кассовые маршруты тестами backend (`backend/src/__tests__/device-*.test.ts`,
  `kitchen-orders.test.ts`, `combo-catalog.test.ts`) и физически на терминале после выкладки.

## Отчёт после каждой выполненной работы (обязательно)

После любой правки/задачи — и в чат, и в итог — давать конкретное описание работы, а не только
«сделал / запушил». Минимальный состав отчёта:

1. **Что изменено** — по файлам: путь → что именно изменено и как (было → стало), и как это
   меняет поведение для пользователя/кассы/админки.
2. **Проверка** — какие команды запускались и их результат (typecheck, тесты с числом passed/failed,
   build, ручные проверки).
3. **Коммит** — SHA и куда запушен (или «локально, не запушен»).
4. **Осталось** — что ещё нужно сделать для результата на проде: миграция, env-переменные,
   выкладка backend, новая сборка APK, smoke-проверка на терминале.

Короткое «запушил» без пунктов 1–4 — не считается отчётом.
