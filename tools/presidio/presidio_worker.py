"""Optional local Presidio PII redaction worker.
Run: uvicorn tools.presidio.presidio_worker:app --host 0.0.0.0 --port 8097
"""
from fastapi import FastAPI
from pydantic import BaseModel
app = FastAPI(title="Sixth Cup Presidio PII worker")
_analyzer = None
_anonymizer = None
def get_engines():
    global _analyzer, _anonymizer
    if _analyzer is None:
        from presidio_analyzer import AnalyzerEngine
        from presidio_anonymizer import AnonymizerEngine
        _analyzer = AnalyzerEngine()
        _anonymizer = AnonymizerEngine()
    return _analyzer, _anonymizer
class Req(BaseModel):
    text: str
    language: str = "en"
@app.get("/health")
def health():
    return {"ok": True}
@app.post("/redact")
def redact(req: Req):
    analyzer, anonymizer = get_engines()
    results = analyzer.analyze(text=req.text, language=req.language)
    return {"text": anonymizer.anonymize(text=req.text, analyzer_results=results).text, "entities": len(results)}
