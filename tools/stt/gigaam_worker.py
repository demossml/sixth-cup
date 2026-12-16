"""Local GigaAM v3 E2E-RNN-T STT worker for Grisha 2.0.

Run:
  pip install -r tools/stt/requirements.txt
  uvicorn tools.stt.gigaam_worker:app --host 0.0.0.0 --port 8095
Backend env: STT_HTTP_URL=http://127.0.0.1:8095
"""
import os
import tempfile
import time
from pathlib import Path
from fastapi import FastAPI, File, Form, UploadFile, HTTPException
from fastapi.responses import JSONResponse

MODEL_ID = os.environ.get("GIGAAM_MODEL_ID", "ai-sage/GigaAM-v4")
REVISION = os.environ.get("GIGAAM_REVISION", "rnnt")
MAX_BYTES = 10 * 1024 * 1024
MAX_SECONDS = 60

app = FastAPI(title="Sixth Cup GigaAM STT worker")
_model = None


def get_model():
    global _model
    if _model is None:
        from transformers import AutoModel
        _model = AutoModel.from_pretrained(MODEL_ID, revision=REVISION, trust_remote_code=True)
    return _model


@app.get("/health")
def health():
    return {"ok": True, "model": MODEL_ID, "revision": REVISION, "loaded": _model is not None}


@app.post("/transcribe")
async def transcribe(audio: UploadFile = File(...), durationSec: float = Form(0)):
    if durationSec and durationSec > MAX_SECONDS:
        raise HTTPException(status_code=400, detail="audio_too_long")
    data = await audio.read()
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=400, detail="audio_too_large")
    suffix = Path(audio.filename or "audio.webm").suffix or ".webm"
    started = time.time()
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
            tmp.write(data)
            tmp_path = tmp.name
        model = get_model()
        result = model.transcribe(tmp_path)
        if isinstance(result, str):
            text = result
        elif isinstance(result, dict):
            text = ((result.get("e2e") or {}).get("text") if isinstance(result.get("e2e"), dict) else None) or ((result.get("raw") or {}).get("text") if isinstance(result.get("raw"), dict) else None) or str(result)
        else:
            text = str(result)
        return JSONResponse({
            "text": text.strip(),
            "provider": "gigaam",
            "model": f"{MODEL_ID}@{REVISION}",
            "latencyMs": int((time.time() - started) * 1000),
        })
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"stt_error: {str(e)[:200]}")
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
