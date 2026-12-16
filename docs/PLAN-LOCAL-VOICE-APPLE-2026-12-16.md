# План: локальный голос на устройствах Apple

Дата: 2026-12-16
Статус: первый этап реализован; требует проверки на реальных iPhone/MacBook.

## Архитектура
- Устройство (iPhone/iPad/MacBook) записывает звук, кодирует в 16k mono и запускает локальный STT в Web Worker.
- Локальный STT: Transformers.js + ONNX Runtime Web (WebGPU при наличии, иначе WASM, q4).
- Если устройство слабое/не поддерживает WebGPU/память/ошибка загрузки модели — автоматический fallback на backend GigaAM-v4 worker.
- DeepSeek и бизнес-логика остаются на backend: браузер не получает API-ключи и не ходит в БД напрямую.
- Настройка режима в голосовом виджете: Авто / На устройстве / Сервер.

## Что реализовано
- `frontend-admin/src/voice/localStt.worker.ts` — Web Worker с Transformers.js pipeline ASR.
- `frontend-admin/src/voice/localStt.ts` — детекция WebGPU/WASM/памяти, декодирование и ресемплинг аудио в 16 kHz, вызов worker, таймаут.
- `VoiceAssistant.tsx` — режим Авто/На устройстве/Сервер, индикатор возможностей устройства, локальное распознавание и fallback на `/api/admin/ai/voice/transcribe`.
- Модель по умолчанию `Xenova/whisper-small`, переопределяется `VITE_LOCAL_STT_MODEL`; рекомендуется проверить `onnx-community/whisper-small`/`large-v3-turbo` и GigaAM ONNX на Apple Silicon.

## Ограничения Apple
- Safari/iOS: WebGPU/WASM и лимиты памяти зависят от версии iOS; модель должна быть лёгкой (q4).
- Первая загрузка модели идёт по сети и кэшируется браузером; нужен индикатор загрузки и согласие пользователя.
- Телефон: батарея/нагрев; при слабом устройстве используется сервер.
- Аудио не отправляется на сервер в локальном режиме; на сервер уходит только текст.

## Проверка
- MacBook Chrome/Safari: локальный STT, время загрузки, RAM.
- iPhone Safari: детекция поддержки, fallback.
- Сравнение WER/латентности локальной модели и GigaAM-v4 worker на фразах кофейни.
