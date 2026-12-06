# Турнир на ставках

NestJS + TypeORM + PostgreSQL + RabbitMQ. Сервис читает события `bet.settled` / `bet.rollback` из RabbitMQ, начисляет очки
(1 очко за 1 USD выигрыша, валюты по курсу из конфига) и отдаёт лидерборд: топ-100 + позиция игрока из `X-Player-Id`.

Всё запускается в Docker, локальный Node не нужен.

## Быстрый старт

```bash
docker compose up -d --build --wait          # postgres, rabbitmq, app (миграции применяются при старте)

# сгенерировать 3000 ставок (перемешанные, с дублями и откатами) и сверить результат с API
docker compose --profile tools run --rm producer random --shuffle --bets 3000 --players 200 \
  --verify-url http://app:3000

curl -s -H 'X-Player-Id: player-0001' localhost:3000/leaderboard | jq
```

Полный прогон с нуля (чистые volume → тесты → стек → сверка): `./scripts/smoke.sh`.

| Что | Где |
|---|---|
| API | http://localhost:3000 |
| RabbitMQ UI | http://localhost:15672 (tournament / tournament) |
| Postgres | localhost:5432, БД `tournament` (tournament / tournament) |

Порты переопределяются переменными `APP_PORT`, `POSTGRES_PORT`, `RABBITMQ_PORT`, `RABBITMQ_UI_PORT`.

## API

### `GET /leaderboard`

Заголовок `X-Player-Id` необязателен.

```json
{
  "top": [
    { "position": 1, "playerId": "p-7", "points": 1520 },
    { "position": 2, "playerId": "p-1", "points": 980 },
    { "position": 2, "playerId": "p-3", "points": 980 },
    { "position": 4, "playerId": "p-9", "points": 15 }
  ],
  "player": { "playerId": "p-42", "position": 117, "points": 3 }
}
```

- Равные очки делят место (1, 2, 2, 4). Внутри места строки идут по `playerId`.
- `player` равен `null`, если заголовка нет. Если игрок не участвует, приходит `{ "position": null, "points": 0 }`.
- В турнире участвует тот, у кого есть хотя бы одна засчитанная и не откаченная ставка, в том числе проигранная (0 очков).

### `GET /health`
`200 {status:"ok", db:true, rabbit:true}` или `503`, если нет связи с БД или брокером.

## События

Exchange `bets` (topic). Тип события задаётся routing key. Очередь сервиса: `tournament.bet-events`, мёртвые письма уходят в `tournament.bet-events.dlq`.

`bet.settled` (схема из задания):
```json
{ "betId": "b-1", "playerId": "p-1", "currency": "EUR", "stake": "10.00", "winAmount": "25.50", "settledAt": "2026-12-01T10:00:00Z" }
```
Суммы принимаются числом или десятичной строкой (строка лучше: точность не теряется). Проигрыш передаётся как `winAmount: 0`.

`bet.rollback` (схема не задана, принята такая):
```json
{ "betId": "b-1", "playerId": "p-1", "rolledBackAt": "2026-12-01T10:05:00Z" }
```
Обязателен только `betId`.

Невалидный JSON или схема, неизвестная валюта или routing key: сообщение сразу уходит в DLQ.
Временные ошибки (например, БД недоступна): сообщение возвращается в очередь после паузы `RETRY_DELAY_MS`.

## Продюсер

```bash
P="docker compose --profile tools run --rm producer"
$P settled  --bet b1 --player alice --currency EUR --stake 10 --win 100
$P rollback --bet b1
$P raw      --key bet.settled --body '{"oops":true}'        # проверить DLQ
$P random   --bets 2000 --players 150 --rollback-rate 0.05 --duplicate-rate 0.03 --shuffle --seed 42 \
            --verify-url http://app:3000
```
`random --verify-url` сам считает ожидаемый результат точной арифметикой и сверяет с API топ целиком и позицию каждого
игрока. Сверка корректна на **пустой** БД (`docker compose down -v`), потому что посторонние игроки меняют позиции.

## Курсы валют

`config/currency-rates.json` монтируется в контейнер. Значение означает, сколько USD стоит 1 единица валюты:
```json
{ "rates": { "USD": "1", "EUR": "1.08", "RUB": "0.011" } }
```
Изменили файл, выполнили `docker compose restart app`. Новый курс применяется к **новым** событиям: курс на момент обработки
сохраняется в `bets.usd_rate`, уже начисленное не пересчитывается (см. DECISIONS.md).

## Тесты

```bash
docker compose --profile test run --build --rm tests          # все тесты (поднимет postgres и rabbitmq)
docker compose --profile test run --build --rm tests npm run test:unit
docker compose --profile test run --build --rm tests npm run test:int
```

| Файл | Что проверяет | Инфраструктура |
|---|---|---|
| `bet-events.spec.ts` | валидация `bet.settled` / `bet.rollback` | — |
| `currency-rates.spec.ts` | курсы: неизвестная валюта, битый конфиг | — |
| `config.spec.ts` | `loadConfig`: значения по умолчанию, обязательные и некорректные env | — |
| `http.spec.ts` | `GET /leaderboard`: 400 на плохой `X-Player-Id`, формат; `/health` 200/503 | — |
| `scoring.int-spec.ts` | конвертация и `floor` от суммы, дубли, откат до и после settled, ничьи, лимит топа, гонки параллельных транзакций со сверкой агрегата с журналом | Postgres |
| `migrate.int-spec.ts` | миграции идемпотентны, конкурентный запуск под advisory lock, откат упавшей миграции | Postgres |
| `consumer.int-spec.ts` | ack после обработки; битый JSON, схема, валюта, routing key уходят в DLQ; временная ошибка ведёт к requeue и успеху; переподключение к брокеру; корректная остановка дообрабатывает и ack-ает | RabbitMQ + Postgres |
| `app.e2e-spec.ts` | весь `AppModule`: события в брокере попадают в БД и в HTTP-лидерборд | RabbitMQ + Postgres |

Интеграционные тесты используют отдельную БД `tournament_test`, а каждый сьют создаёт в RabbitMQ свои exchange и очереди
со случайными именами. Поэтому тесты можно запускать при поднятом стеке: работающий сервис не перехватит их сообщения.
Без `TEST_DATABASE_URL` / `TEST_RABBITMQ_URL` интеграционные сьюты пропускаются.

Тесты проверены на мутациях: если подменить отправку в DLQ на ack или считать `floor` по каждой ставке, падают 9 тестов.

## Миграции

Схема описана TypeORM-миграциями в `src/db/migrations` (таблица учёта `typeorm_migrations`, `synchronize` выключен).
Сервис применяет их сам при старте под `pg_advisory_lock`. Вручную через CLI:

```bash
docker compose exec app npm run migration:show
docker compose exec app npm run migration:revert
```

Если volume остался от версии без TypeORM, его нужно пересоздать: `docker compose down -v`.

## Конфигурация (env)

| Переменная | По умолчанию | |
|---|---|---|
| `DATABASE_URL` | — | Postgres |
| `RABBITMQ_URL` | — | RabbitMQ |
| `RABBITMQ_EXCHANGE` / `RABBITMQ_QUEUE` | `bets` / `tournament.bet-events` | |
| `RABBITMQ_DLX` / `RABBITMQ_DLQ` | `bets.dlx` / `tournament.bet-events.dlq` | |
| `RABBITMQ_PREFETCH` | `20` | параллелизм обработки |
| `CURRENCY_RATES_FILE` | `config/currency-rates.json` | |
| `LEADERBOARD_SIZE` | `100` | |
| `RETRY_DELAY_MS` | `1000` | пауза перед requeue при временной ошибке |
| `PORT` | `3000` | |

## Структура

```
src/
  events/        контракт и валидация событий
  rates/         курсы валют
  scoring/       начисление и откат очков (транзакции, идемпотентность)
  leaderboard/   GET /leaderboard
  messaging/     топология RabbitMQ и консьюмер
  db/            TypeORM: сущности (entities/), миграции (migrations/), DataSource, раннер миграций
  producer/      CLI тестового продюсера
test/            *.spec.ts — unit, *.int-spec.ts — на Postgres
```
