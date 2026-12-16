"""Local document conversion worker using Docling.

Run: uvicorn tools.docling.docling_worker:app --host 0.0.0.0 --port 8096
Backend env: DOCLING_HTTP_URL=http://127.0.0.1:8096
"""
import os, tempfile, time
from pathlib import Path
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import JSONResponse

MAX_BYTES = 20 * 1024 * 1024
app = FastAPI(title="Sixth Cup Docling worker")
_converter = None

def get_converter():
    global _converter
    if _converter is None:
        from docling.document_converter import DocumentConverter
        _converter = DocumentConverter()
    return _converter

@app.get("/health")
def health():
    return {"ok": True, "converterLoaded": _converter is not None}

@app.post("/extract")
async def extract(file: UploadFile = File(...)):
    data = await file.read()
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=400, detail="file_too_large")
    suffix = Path(file.filename or "document.pdf").suffix or ".pdf"
    tmp = None
    started = time.time()
    try:
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as f:
            f.write(data); tmp = f.name
        res = get_converter().convert(tmp)
        doc = res.document
        text = doc.export_to_markdown() if hasattr(doc, "export_to_markdown") else str(doc)
        return JSONResponse({"text": text, "pages": getattr(doc, "num_pages", None), "latencyMs": int((time.time()-started)*1000), "provider": "docling"})
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"docling_error: {str(e)[:200]}")
    finally:
        if tmp:
            try: os.unlink(tmp)
            except OSError: pass
