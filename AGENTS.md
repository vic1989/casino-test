# AGENTS.md

Инструкции для AI-агентов и разработчиков, которые работают с репозиторием.

## Окружение
- Всё запускается через Docker: локальный Node может быть старым (проект требует Node 22). Не запускайте `npm` на хосте.
- Стек: `docker compose up -d --build --wait`.
- Тесты и typecheck: `docker compose --profile test run --build --rm tests sh -c "npm run typecheck && npm test"`.
- Сквозная проверка с нуля: `./scripts/smoke.sh` (удаляет volume!).
- Изменили зависимости в `package.json`? Обновите lock в контейнере:
  `docker run --rm -u $(id -u):$(id -g) -e npm_config_cache=/tmp/.npm -v "$PWD":/app -w /app node:22-alpine npm install --package-lock-only`.

## Инварианты (не ломать)
1. **`player_scores` — производная от `bets`.** Любое изменение очков идёт в одной транзакции с изменением `bets`.
   Для каждого игрока: `total_win_usd = sum(win_usd)` и `active_bets = count(*)` по `bets` со `status='settled'`;
   `points = floor(total_win_usd)`. Это проверяет интеграционный тест на гонки.
2. **Идемпотентность по `bet_id`.** Повторная доставка любого события ничего не меняет. Не заменяйте
   `INSERT ... ON CONFLICT DO NOTHING` (в QueryBuilder это `.orIgnore()`) на «SELECT, потом INSERT» или на
   `repository.save()`: появится гонка. Инкременты очков пишутся как `set({ col: () => 'col + :x' })`, без
   read-modify-write через сущность.
3. **Порядок в `applyRollback`:** сначала вставка «надгробия», потом UPDATE. Именно этот порядок даёт корректность
   при гонке settled/rollback (INSERT ON CONFLICT ждёт коммита конкурента). Подробности в DECISIONS.md.
4. **Деньги не считаются во float.** Суммы передаются строками, умножение делает Postgres `numeric`.
5. **Ack только после коммита.** Невалидные сообщения уходят в DLQ (`nack requeue=false`), временные ошибки возвращаются в очередь (`requeue=true`).
6. Схема меняется только новой TypeORM-миграцией в `src/db/migrations/` (класс нужно добавить в `MIGRATIONS` в
   `src/db/data-source-options.ts`, глобов нет). Применённые миграции не редактируются. `synchronize` не включать.
   Миграции пишутся вручную: CHECK-ограничения и частичный индекс `migration:generate` не выразит.

## Стиль
- TypeScript strict. Доступ к БД через TypeORM: чтение через репозитории, запись в `ScoringService` через QueryBuilder
  внутри `dataSource.transaction`.
- В QueryBuilder `.returning()` передаётся **строкой** (`'player_id, win_usd'`) вместе с `.updateEntity(false)`.
  Форму с массивом TypeORM молча подменяет своим RETURNING, и нужные поля приходят `undefined`.
- Денежные поля (`numeric`) в сущностях имеют тип `string`. Не превращайте их в `number`.
- Валидация входящих событий находится в `src/events/bet-events.ts`. Ошибки там бросают `InvalidEventError`, и сообщение уходит в DLQ.
- Тесты: `*.spec.ts` — без инфраструктуры, `*.int-spec.ts` и `*.e2e-spec.ts` — на реальных Postgres/RabbitMQ.
  Новая логика начисления требует теста в `test/scoring.int-spec.ts`, а изменение обработки сообщений —
  теста в `test/consumer.int-spec.ts`. Тестовая топология RabbitMQ создаётся через `testConfig()` из `test/helpers.ts`
  (случайные имена), а не на боевых именах очередей.
- Принятые решения и их причины записываются в `DECISIONS.md`.
