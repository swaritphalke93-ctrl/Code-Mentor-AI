"""CodeMentor AI demo backend. Run with: python app.py"""

from __future__ import annotations

import os
import re
import threading
import time
from collections import defaultdict, deque
from pathlib import Path

from dotenv import load_dotenv
from flask import Flask, abort, jsonify, request, send_from_directory
from flask_cors import CORS
from google import genai
from google.genai import types
from supabase import Client, create_client

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env", encoding="utf-8-sig")

LANGUAGES = {"C", "Python", "Java"}
MAX_QUESTION = 1000
MAX_CODE = 12000
RATE_MAX = 20
RATE_SECONDS = 60
API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip()
LIVE_MODE = os.getenv("CODEMENTOR_MODE", "demo").strip().lower() == "live" and bool(API_KEY)

_gemini_client = genai.Client(api_key=API_KEY) if API_KEY else None

SUPABASE_URL = os.getenv("SUPABASE_URL", "").strip()
SUPABASE_KEY = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
_supabase: Client | None = create_client(SUPABASE_URL, SUPABASE_KEY) if (SUPABASE_URL and SUPABASE_KEY) else None

PUBLIC_FILES = {
    "index.html", "styles.css", "script.js",
    "demo.html", "demo.css", "enhance.css", "enhance.js", "about.html",
}
app = Flask(__name__, static_folder=None)
app.config["MAX_CONTENT_LENGTH"] = 20 * 1024
CORS(
    app,
    resources={r"/api/*": {"origins": [r"http://localhost:\d+", r"http://127\.0\.0\.1:\d+"]}},
)

_requests: dict[str, deque[float]] = defaultdict(deque)
_request_lock = threading.Lock()
_stats = {"mentor": 0, "check-code": 0, "explain": 0, "practice": 0}

SYSTEM_PROMPT = (
    "You are a patient programming mentor for first-year students learning {language}. "
    "Use simple English and fewer than 200 words. Include one small example. "
    "Guide the student with a hint or explanation instead of only giving a full solution. "
    "Reply in plain text without Markdown or HTML. Do not claim code was executed."
)

OFFLINE_ANSWERS = {
    "variable": "A variable is a named place to keep a value. Example: Python uses age = 18; C and Java can use int age = 18;. Try changing 18 and printing age.",
    "loop": "A loop repeats a group of instructions. For example, Python's for number in range(3): repeats for 0, 1 and 2. Which part would you change to repeat more times?",
    "function": "A function is a named group of steps you can use again. Start by finding its name, inputs, and returned result.",
    "array": "An array or list stores several values in order. Positions often start at 0, so position 1 means the second item.",
    "index": "An index error means the requested position is outside the collection. A three-item list has positions 0, 1 and 2.",
    "if": "An if statement runs code when a condition is true. Use == to compare two values; = assigns a value.",
    "class": "A class is a plan for making objects. It describes the data and actions each object can have.",
    "pointer": "In C, a pointer stores a memory address. For example, int *p = &score; makes p point to score.",
}

PRACTICE_QUESTIONS = {
    "Python": {"question": "Which symbol compares two values for equality in Python?", "choices": ["=", "==", ":", "->"], "answer_index": 1, "hint": "One equals sign assigns; think of the operator with two signs."},
    "C": {"question": "Which header provides printf in a basic C program?", "choices": ["<stdio.h>", "<string.h>", "<math.h>", "<time.h>"], "answer_index": 0, "hint": "Its name refers to standard input and output."},
    "Java": {"question": "Which method compares the text inside two Java String values?", "choices": ["same()", "equals()", "compareToInt()", "==()"], "answer_index": 1, "hint": "It is an instance method on String."},
}


def is_rate_limited(ip: str) -> bool:
    now = time.monotonic()
    with _request_lock:
        bucket = _requests[ip]
        while bucket and now - bucket[0] >= RATE_SECONDS:
            bucket.popleft()
        if len(bucket) >= RATE_MAX:
            return True
        bucket.append(now)
        return False


def request_data() -> tuple[dict | None, tuple | None]:
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return None, (jsonify(error="Send a JSON object."), 400)
    language = data.get("language")
    if not isinstance(language, str) or language not in LANGUAGES:
        return None, (jsonify(error="Language must be C, Python, or Java."), 400)
    return data, None


def limited_response():
    if is_rate_limited(request.remote_addr or "unknown"):
        return jsonify(error="Too many requests. Please wait a minute and try again."), 429
    return None


def ask_model(language: str, task: str, text: str) -> str:
    if not _gemini_client:
        raise ValueError("Gemini API key is not configured.")
    response = _gemini_client.models.generate_content(
        model=MODEL,
        contents=text,
        config=types.GenerateContentConfig(
            system_instruction=SYSTEM_PROMPT.format(language=language) + " " + task,
            max_output_tokens=350,
        ),
    )
    answer = (response.text or "").strip()
    if not answer:
        raise ValueError("The AI service returned no text.")
    return answer


def answer_or_demo(language: str, task: str, text: str, fallback: str) -> tuple[str, str]:
    if LIVE_MODE:
        try:
            return ask_model(language, task, text), "ai"
        except Exception as exc:
            app.logger.warning("AI request failed; using a demo answer (%s).", type(exc).__name__)
    return fallback, "demo"


def offline_answer(question: str, language: str) -> str:
    normalized = question.lower()
    for topic, answer in OFFLINE_ANSWERS.items():
        if topic in normalized or (topic == "variable" and "var" in normalized):
            return answer
    return f"Let's take this one step at a time in {language}. Try identifying the input, the operation, and the expected result. What have you tried so far?"


def validate_text(value, name: str, maximum: int):
    if not isinstance(value, str) or not value.strip():
        return None, (jsonify(error=f"{name} cannot be empty."), 400)
    if len(value) > maximum:
        return None, (jsonify(error=f"{name} must be {maximum} characters or fewer."), 400)
    return value.strip(), None


def get_user_id() -> str | None:
    if not _supabase:
        return None
    auth_header = request.headers.get("Authorization", "")
    if not auth_header.startswith("Bearer "):
        return None
    token = auth_header[7:].strip()
    if not token:
        return None
    try:
        user_resp = _supabase.auth.get_user(token)
        return user_resp.user.id if user_resp and user_resp.user else None
    except Exception:
        return None


@app.get("/")
def home():
    return send_from_directory(BASE_DIR, "index.html")


@app.get("/demo")
def demo_home():
    return send_from_directory(BASE_DIR, "demo.html")


@app.get("/<path:name>")
def public_file(name: str):
    if name not in PUBLIC_FILES:
        abort(404)
    return send_from_directory(BASE_DIR, name)


@app.get("/api/health")
@app.get("/api/status")
def health():
    return jsonify(status="ok", mode="live" if LIVE_MODE else "demo", ai_configured=bool(API_KEY), model=MODEL if LIVE_MODE else None)


@app.get("/api/config")
def public_config():
    return jsonify(
        supabase_url=SUPABASE_URL,
        supabase_anon_key=os.getenv("SUPABASE_ANON_KEY", "").strip(),
    )


@app.post("/api/mentor")
def mentor():
    data, error = request_data()
    if error:
        return error
    question, error = validate_text(data.get("question"), "Question", MAX_QUESTION)
    if error:
        return error
    if response := limited_response():
        return response
    fallback = offline_answer(question, data["language"])
    answer, source = answer_or_demo(data["language"], "Answer the student's programming question and offer a useful next step.", question, fallback)
    _stats["mentor"] += 1
    return jsonify(answer=answer, source=source)


@app.post("/api/copilot")
def copilot():
    data, error = request_data()
    if error:
        return error
    question, error = validate_text(data.get("question"), "Question", MAX_QUESTION)
    if error:
        return error
    if response := limited_response():
        return response
    code = data.get("code", "")
    prompt = question if not isinstance(code, str) or not code.strip() else f"Student's current code:\n{code[:MAX_CODE]}\n\nQuestion: {question}"
    fallback = offline_answer(question, data["language"])
    answer, source = answer_or_demo(data["language"], "You are an inline Copilot. Give a short, clear, beginner-friendly answer.", prompt, fallback)
    return jsonify(answer=answer, source=source)


@app.post("/api/check-code")
def check_code():
    data, error = request_data()
    if error:
        return error
    code, error = validate_text(data.get("code"), "Code", MAX_CODE)
    if error:
        return error
    if response := limited_response():
        return response
    language = data["language"]
    findings = []
    for number, line in enumerate(code.splitlines(), 1):
        stripped = line.strip()
        if language == "Python" and re.match(r"^if\b.*(?<![=!<>])=(?!=).*", stripped):
            findings.append({"line": number, "message": "This looks like assignment inside an if condition.", "suggestion": "Use == to compare values and end a Python if line with a colon."})
        elif language in {"C", "Java"} and re.match(r"^if\s*\([^)]*(?<![=!<>])=(?!=)[^)]*\)", stripped):
            findings.append({"line": number, "message": "This condition may assign a value instead of comparing it.", "suggestion": "Check whether you meant to use ==."})
    if findings:
        summary = "I found a common pattern to review. Check the marked line and decide whether the suggestion fits your code."
    else:
        summary = "No supported common mistake was found. This demo uses simple rules and does not compile or run your code."
    if LIVE_MODE:
        summary, source = answer_or_demo(language, "Review the code for beginner mistakes. Never execute it. State that feedback is suggestions, not compilation.", code, summary)
    else:
        source = "demo"
    _stats["check-code"] += 1
    return jsonify(findings=findings, summary=summary, source=source, executed=False)


@app.post("/api/explain")
def explain():
    data, error = request_data()
    if error:
        return error
    code, error = validate_text(data.get("code"), "Code", MAX_CODE)
    if error:
        return error
    if response := limited_response():
        return response
    language = data["language"]
    if LIVE_MODE:
        explanation, source = answer_or_demo(language, "Explain the code line by line for a beginner.", code, "Read each line and identify the value it changes or the action it performs.")
        lines = [{"line": 1, "code": code.splitlines()[0], "note": explanation}]
    else:
        source = "demo"
        lines = []
        for number, line in enumerate(code.splitlines(), 1):
            stripped = line.strip()
            if not stripped:
                note = "Blank line makes the code easier to read."
            elif stripped.startswith(("#", "//")):
                note = "This is a comment for the reader."
            elif "print(" in stripped or "printf(" in stripped or "System.out.print" in stripped:
                note = "This line displays information. Look at the value inside the print call."
            elif "=" in stripped:
                note = "This line may store a value. Find the name on the left and value on the right."
            else:
                note = f"Read this {language} statement and notice which part runs next."
            lines.append({"line": number, "code": line, "note": note})
    _stats["explain"] += 1
    return jsonify(explanation=lines, source=source)


@app.post("/api/practice")
def practice():
    data, error = request_data()
    if error:
        return error
    if response := limited_response():
        return response
    question = dict(PRACTICE_QUESTIONS[data["language"]])
    question["language"] = data["language"]
    question["source"] = "demo"
    _stats["practice"] += 1
    return jsonify(question)


@app.get("/api/progress")
def progress():
    user_id = get_user_id()
    if _supabase and user_id:
        runs = _supabase.table("code_runs").select("*").eq("user_id", user_id).order("created_at", desc=True).limit(20).execute()
        quizzes = _supabase.table("quiz_attempts").select("*").eq("user_id", user_id).order("created_at", desc=True).limit(50).execute()
        return jsonify(source="supabase", code_runs=runs.data or [], quiz_attempts=quizzes.data or [])
    return jsonify(source="browser-local-storage", message="Quiz progress and run history are saved in this browser.", api_requests=dict(_stats))


@app.post("/api/progress")
def save_progress():
    user_id = get_user_id()
    if not _supabase or not user_id:
        return jsonify(error="Authentication required to save cloud progress."), 401
    data = request.get_json(silent=True) or {}
    kind = data.get("type")
    if kind == "quiz":
        _supabase.table("quiz_attempts").insert({
            "user_id": user_id,
            "language": data.get("language", "Python"),
            "question": data.get("question", ""),
            "is_correct": bool(data.get("is_correct")),
        }).execute()
        return jsonify(saved=True)
    if kind == "code_run":
        _supabase.table("code_runs").insert({
            "user_id": user_id,
            "language": data.get("language", "Python"),
            "tool": data.get("tool", "detective"),
            "code": data.get("code", ""),
            "findings": data.get("findings", []),
            "summary": data.get("summary", ""),
        }).execute()
        return jsonify(saved=True)
    return jsonify(error="Invalid progress type."), 400


@app.delete("/api/progress")
def delete_progress():
    user_id = get_user_id()
    if not _supabase or not user_id:
        return jsonify(error="Authentication required."), 401
    _supabase.table("code_runs").delete().eq("user_id", user_id).execute()
    _supabase.table("quiz_attempts").delete().eq("user_id", user_id).execute()
    return jsonify(cleared=True)


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=False)
