/* =========================================================
   CodeMentor AI — frontend logic
   ========================================================= */
"use strict";

// Change this if your Flask route is different.
const API_URL = "/api/mentor";

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const LANGS = { c: "C", python: "Python", java: "Java" };

const store = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { toast("Could not save in this browser"); } }
};

let toastTimer;
function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
}

/* ---------- Navigation ---------- */
const VIEWS = { desk: "Desk", detective: "Error Detective", explain: "Explainer", mentor: "Mentor", practice: "Practice", progress: "My Progress" };

function route() {
  const name = location.hash.slice(1);
  if (name === "sheet") return;
  const view = VIEWS[name] ? name : "desk";
  $$(".view").forEach(v => (v.hidden = v.id !== "view-" + view));
  $$(".tabs a").forEach(a => a.dataset.view === view ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"));
  if (view === "progress") renderProgress();
  if (view === "desk") renderDesk();
  window.scrollTo(0, 0);
}

/* ---------- Language pickers ---------- */
const lang = { detective: "python", explain: "python", mentor: "python", practice: "python" };
$$(".langs").forEach(group => {
  const key = group.dataset.group;
  group.innerHTML = Object.entries(LANGS).map(([id, label]) =>
    `<button type="button" data-lang="${id}" aria-pressed="${id === lang[key]}">${label}</button>`).join("");
  group.addEventListener("click", e => {
    const b = e.target.closest("button");
    if (!b) return;
    lang[key] = b.dataset.lang;
    $$("button", group).forEach(x => x.setAttribute("aria-pressed", x === b));
    if (key === "practice") startQuiz();
    if (key === "detective") resetResults();
    if (key === "explain") $("#explanation").hidden = true;
  });
});

/* ---------- Editors ---------- */
function syncGutter(area) {
  const gutter = area.previousElementSibling;
  gutter.textContent = area.value.split("\n").map((_, i) => i + 1).join("\n") + "\n";
  gutter.scrollTop = area.scrollTop;
}
$$(".editor textarea").forEach(area => {
  area.addEventListener("input", () => syncGutter(area));
  area.addEventListener("scroll", () => (area.previousElementSibling.scrollTop = area.scrollTop));
  // Tab indents. Press Escape first to move focus out with Tab.
  let escaped = false;
  area.addEventListener("keydown", e => {
    if (e.key === "Escape") { escaped = true; return; }
    if (e.key === "Tab" && !e.shiftKey && !escaped) {
      e.preventDefault();
      area.setRangeText("    ", area.selectionStart, area.selectionEnd, "end");
      syncGutter(area);
    }
    escaped = false;
  });
});
function setCode(area, code) { area.value = code; syncGutter(area); }

const BUGGY = {
  python: 'marks = 72\nif marks = 40\n    print "Pass"\nelse\n    print("Fail")',
  c: 'void main() {\n    int age;\n    scanf("%d", age)\n    if (age = 18) {\n        printf("Adult\\n");\n    }\n}',
  java: 'public class Main {\n    public static void main(String[] args) {\n        string name = "Asha"\n        system.out.println(name);\n        if (name == "Asha") {\n            System.out.println("Hello");\n        }\n    }\n}'
};
const CLEAN = {
  python: '# Add the numbers 1 to 5\ntotal = 0\nfor i in range(1, 6):\n    total += i\nprint("Total:", total)',
  c: '#include <stdio.h>\n\nint main() {\n    int total = 0;\n    for (int i = 1; i <= 5; i++) {\n        total += i;\n    }\n    printf("Total: %d\\n", total);\n    return 0;\n}',
  java: 'public class Main {\n    public static void main(String[] args) {\n        int total = 0;\n        for (int i = 1; i <= 5; i++) {\n            total += i;\n        }\n        System.out.println("Total: " + total);\n    }\n}'
};

/* ---------- Analysis engine (rule based) ---------- */

// Blank out string contents and comments so rules never match inside them.
function maskCode(code, language) {
  let inBlock = false, triple = "";
  return code.split("\n").map(line => {
    let out = "", quote = "", commentAt = -1, unclosed = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i], two = line.substr(i, 2), three = line.substr(i, 3);
      if (inBlock) { if (two === "*/") { inBlock = false; out += "  "; i++; } else out += " "; continue; }
      if (triple) { if (three === triple) { out += triple; triple = ""; i += 2; } else out += "_"; continue; }
      if (quote) {
        if (ch === "\\") { out += "__".slice(0, line.length - i); i++; }
        else if (ch === quote) { out += ch; quote = ""; }
        else out += "_";
        continue;
      }
      if (language === "python" && (three === '"""' || three === "'''")) { triple = three; out += three; i += 2; continue; }
      if ((language === "python" && ch === "#") || (language !== "python" && two === "//")) { commentAt = i; break; }
      if (language !== "python" && two === "/*") { inBlock = true; commentAt = i; out += "  "; i++; continue; }
      if (ch === '"' || ch === "'") quote = ch;
      out += ch;
    }
    if (quote) unclosed = true;
    return { raw: line, code: out, commentAt, unclosed };
  });
}

// Position of a lone "=" at a given bracket depth, or -1.
function findAssign(text, wantedDepth) {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === "=" && depth === wantedDepth && text[i + 1] !== "=" && !"=!<>+-*/%&|^:".includes(text[i - 1] || " ")) return i;
  }
  return -1;
}

function hasTopColon(text) {
  let depth = 0;
  for (const c of text) {
    if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (c === ":" && depth === 0) return true;
  }
  return false;
}

// Insert text at the end of the code part of a line, before any comment.
function appendToCode(line, commentAt, addition) {
  const head = commentAt >= 0 ? line.slice(0, commentAt) : line;
  const trimmed = head.trimEnd();
  return trimmed + addition + head.slice(trimmed.length) + (commentAt >= 0 ? line.slice(commentAt) : "");
}

function analyze(source, language) {
  const lines = maskCode(source.replace(/\r/g, ""), language);
  const fixed = lines.map(l => l.raw);
  const issues = [];
  const add = (i, type, message) => issues.push({ line: i + 1, type, message });
  let depth = 0;

  // Replace every match found in real code (not in strings or comments).
  function replaceInCode(i, regex, replacement, message, type = "error") {
    const hits = [...maskCode(fixed[i], language)[0].code.matchAll(regex)];
    if (!hits.length) return;
    hits.reverse().forEach(m => {
      const value = typeof replacement === "function" ? replacement(m) : replacement;
      fixed[i] = fixed[i].slice(0, m.index) + value + fixed[i].slice(m.index + m[0].length);
    });
    add(i, type, message);
  }

  lines.forEach((line, i) => {
    const text = line.code.trim();
    const startDepth = depth;
    for (const c of line.code) {
      if ("([".includes(c)) depth++;
      else if (")]".includes(c)) depth--;
    }
    if (line.unclosed) add(i, "error", "This string is missing its closing quote.");
    if (!text) return;

    if (language === "python") {
      replaceInCode(i, /\btrue\b/g, "True", "Python writes True with a capital T.");
      replaceInCode(i, /\bfalse\b/g, "False", "Python writes False with a capital F.");
      replaceInCode(i, /\bnull\b/g, "None", "Python uses None instead of null.");

      const print = line.code.match(/^(\s*)print\s+(?![\s=(.])/);
      if (print && !line.unclosed) {
        const body = (line.commentAt >= 0 ? fixed[i].slice(0, line.commentAt) : fixed[i]).slice(print[0].length).trimEnd();
        const comment = line.commentAt >= 0 ? "  " + line.raw.slice(line.commentAt) : "";
        fixed[i] = `${print[1]}print(${body})${comment}`;
        add(i, "error", "print is a function, so it needs brackets.");
      }

      if (startDepth === 0 && /^(if|elif|while)\b/.test(text)) {
        const now = maskCode(fixed[i], language)[0].code;
        const at = findAssign(now, 0);
        if (at >= 0) {
          fixed[i] = fixed[i].slice(0, at) + "==" + fixed[i].slice(at + 1);
          add(i, "error", "A single = stores a value. Use == to compare.");
        }
      }

      if (startDepth === 0 && depth === 0 && /^(if|elif|else|for|while|def|class|try|except|finally|with)\b/.test(text)
          && !hasTopColon(text) && !text.endsWith("\\")) {
        const now = maskCode(fixed[i], language)[0];
        fixed[i] = appendToCode(fixed[i], now.commentAt, ":");
        add(i, "error", "This block line must end with a colon.");
      }
      if (/^\t+ | ^ +\t/.test(line.raw) || /^ +\t/.test(line.raw)) add(i, "warn", "Tabs and spaces are mixed. Use 4 spaces.");
      return;
    }

    if (language === "java") {
      replaceInCode(i, /\bsystem\.out\b/g, "System.out", "System starts with a capital S.");
      replaceInCode(i, /\bstring\b/g, "String", "The type is String with a capital S.");
      replaceInCode(i, /\.Print(ln)?\b/g, m => ".print" + (m[1] || ""), "Method names start with a small letter: print, println.");
      if (/[\w)\]]\s*[=!]=\s*"|"\s*[=!]=/.test(line.code)) add(i, "warn", "== does not compare text in Java. Use .equals().");
    }

    if (language === "c") {
      replaceInCode(i, /\bPrintf\b/g, "printf", "C is case-sensitive: write printf.");
      replaceInCode(i, /\bvoid\s+main\b/g, "int main", "Standard C declares main as int main.", "warn");
      if (/\bgets\s*\(/.test(line.code)) add(i, "warn", "gets() is unsafe and removed from C. Use fgets().");
      const scan = line.code.match(/\bscanf\s*\(\s*"[^"]*"\s*,/);
      if (scan) {
        const format = line.raw.slice(scan.index, scan.index + scan[0].length);
        const args = line.code.slice(scan.index + scan[0].length);
        const single = args.match(/^(\s*)([A-Za-z_]\w*)\s*\)/);
        if (single && /%[dfcu]|%lf|%ld/.test(format)) {
          const at = scan.index + scan[0].length + single[1].length;
          fixed[i] = fixed[i].slice(0, at) + "&" + fixed[i].slice(at);
          add(i, "error", "scanf needs the address of the variable: add &.");
        }
      }
    }

    const cond = line.code.match(/\b(if|while)\s*\(/);
    if (cond) {
      const now = maskCode(fixed[i], language)[0].code;
      const from = now.search(/\b(if|while)\s*\(/);
      const at = findAssign(now.slice(from), 1);
      if (at >= 0) {
        fixed[i] = fixed[i].slice(0, from + at) + "==" + fixed[i].slice(from + at + 1);
        add(i, "error", "A single = stores a value. Use == to compare.");
      }
    }

    // Missing semicolon
    const next = (lines.slice(i + 1).find(l => l.code.trim()) || { code: "" }).code.trim();
    const isHeader = /^(}?\s*)?(if|for|while|switch|else|do|else\s+if)\b/.test(text) && /(\)|else|do)$/.test(text);
    if (depth === 0 && !text.startsWith("#") && !text.startsWith("@") && !isHeader && !line.unclosed
        && /([\w\]\)"']|\+\+|--)$/.test(text) && !/^(else|do)$/.test(text)
        && !/^[{.+\-*\/&|?:=]/.test(next)) {
      const now = maskCode(fixed[i], language)[0];
      fixed[i] = appendToCode(fixed[i], now.commentAt, ";");
      add(i, "error", "This statement is missing a semicolon.");
    }
  });

  // Bracket balance
  const pairs = { ")": "(", "]": "[", "}": "{" };
  const stack = [];
  lines.forEach((line, i) => {
    for (const c of line.code) {
      if ("([{".includes(c)) stack.push({ c, i });
      else if (pairs[c]) {
        if (stack.length && stack[stack.length - 1].c === pairs[c]) stack.pop();
        else add(i, "error", `This ${c} has no matching ${pairs[c]}.`);
      }
    }
  });
  stack.forEach(s => add(s.i, "error", `This ${s.c} is never closed.`));

  if (language === "c" && lines.some(l => /\b(printf|scanf)\s*\(/i.test(l.code)) && !/#\s*include\s*<stdio\.h>/.test(source)) {
    add(0, "error", "Add #include <stdio.h> to use printf or scanf.");
    fixed.unshift("#include <stdio.h>");
  }

  // Quality score, with reasons the student can see
  const errors = issues.filter(x => x.type === "error").length;
  const warnings = issues.length - errors;
  const deductions = [];
  if (errors) deductions.push([`${errors} error${errors > 1 ? "s" : ""}`, errors * 12]);
  if (warnings) deductions.push([`${warnings} warning${warnings > 1 ? "s" : ""}`, warnings * 5]);
  if (lines.length > 4 && !lines.some(l => l.commentAt >= 0)) deductions.push(["No comments", 5]);
  if (lines.some(l => l.raw.length > 80)) deductions.push(["Lines over 80 characters", 5]);
  const score = Math.max(0, 100 - deductions.reduce((sum, d) => sum + d[1], 0));

  issues.sort((a, b) => a.line - b.line);
  return { issues, fixed: fixed.join("\n"), score, deductions, source, language };
}

/* ---------- Detective UI ---------- */
let lastResult = null;

function resetResults() {
  lastResult = null;
  $("#results").hidden = true;
  $("#grade").innerHTML = '<p class="empty">Your score appears here after marking.</p>';
}

function renderAnalysis() {
  const code = $("#detCode").value;
  if (!code.trim()) { toast("Type or paste some code first"); return; }
  const r = (lastResult = analyze(code, lang.detective));
  const verdict = !r.issues.length ? "No common mistakes found" : r.score >= 70 ? "Nearly there" : "Let's fix these together";

  $("#grade").innerHTML = `
    <div class="score">
      <svg viewBox="0 0 170 130" aria-hidden="true"><path d="M140 28C105-2 28 8 14 58s38 70 88 62 70-52 48-84C138 20 112 10 78 14"/></svg>
      <strong>${r.score}</strong>
    </div>
    <p class="verdict">${verdict}</p>
    <ul>${r.deductions.map(d => `<li>${esc(d[0])}: minus ${d[1]}</li>`).join("") || "<li>No marks lost.</li>"}</ul>`;

  const fixedLines = r.fixed.split("\n");
  const offset = fixedLines.length - r.source.split("\n").length; // added #include
  $("#pane-marked").innerHTML = r.source.split("\n").map((text, i) => {
    const found = r.issues.filter(x => x.line === i + 1);
    const type = found.some(x => x.type === "error") ? "error" : found.length ? "warn" : "";
    const suggestion = found.length && fixedLines[i + offset] !== text ? `<code>${esc(fixedLines[i + offset].trim())}</code>` : "";
    return `<div class="pline ${type}"><i>${i + 1}</i><pre>${esc(text) || " "}</pre>
      <div class="note">${found.map(x => `<p>${esc(x.message)}</p>`).join("")}${suggestion}</div></div>`;
  }).join("");

  renderCompare(r.source.split("\n"), fixedLines);
  $("#applyBtn").disabled = r.fixed === r.source;
  $("#results").hidden = false;
}

// Line diff using longest common subsequence
function renderCompare(a, b) {
  const table = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const left = [], right = [];
  let i = 0, j = 0;
  const span = (t, cls = "") => `<span class="${cls}">${esc(t)}</span>`;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { left.push(span(a[i++])); right.push(span(b[j++])); }
    else if (j >= b.length || (i < a.length && table[i + 1][j] >= table[i][j + 1])) left.push(span(a[i++], "del"));
    else right.push(span(b[j++], "add"));
  }
  $("#pane-compare").innerHTML = `<div><h3>Your code</h3><pre>${left.join("")}</pre></div><div><h3>Suggested code</h3><pre>${right.join("")}</pre></div>`;
}

$("#analyzeBtn").addEventListener("click", renderAnalysis);
$("#sampleBtn").addEventListener("click", () => { setCode($("#detCode"), BUGGY[lang.detective]); resetResults(); });
$("#applyBtn").addEventListener("click", () => {
  setCode($("#detCode"), lastResult.fixed);
  renderAnalysis();
  toast("Corrected code applied");
});
$(".subtabs").addEventListener("click", e => {
  const b = e.target.closest("button");
  if (!b) return;
  $$(".subtabs button").forEach(x => x.setAttribute("aria-pressed", x === b));
  $("#pane-marked").hidden = b.dataset.pane !== "marked";
  $("#pane-compare").hidden = b.dataset.pane !== "compare";
});
$("#reportBtn").addEventListener("click", () => {
  const r = lastResult;
  const report = [
    "CodeMentor AI - Debugging Report",
    "Date: " + new Date().toLocaleString(),
    "Language: " + LANGS[r.language],
    "Quality score: " + r.score + "/100",
    "", "ISSUES",
    ...(r.issues.length ? r.issues.map(x => `Line ${x.line} [${x.type}] ${x.message}`) : ["No common mistakes found."]),
    "", "ORIGINAL CODE", r.source,
    "", "SUGGESTED CODE", r.fixed,
    "", "Note: rule-based checks only. This is not a compiler."
  ].join("\n");
  const url = URL.createObjectURL(new Blob([report], { type: "text/plain" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: "codementor-report.txt" });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast("Report downloaded");
});

/* ---------- Output simulator ---------- */
const unescapeText = s => s.replace(/\\(n|t|\\|"|')/g, (_, c) => (c === "n" ? "\n" : c === "t" ? "\t" : c));

function simulate(code, language) {
  let output = "", skipped = [];
  const literal = /^\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(-?\d+(?:\.\d+)?))\s*/;
  code.split("\n").forEach((line, i) => {
    const t = line.trim();
    let m;
    if (language === "python" && (m = t.match(/^print\((.*)\)\s*(#.*)?$/))) {
      let rest = m[1], parts = [];
      while (rest.trim()) {
        const v = rest.match(literal);
        if (!v) return skipped.push(i + 1);
        parts.push(unescapeText(v[1] ?? v[2] ?? v[3]));
        rest = rest.slice(v[0].length);
        if (rest.startsWith(",")) rest = rest.slice(1);
        else if (rest) return skipped.push(i + 1);
      }
      output += parts.join(" ") + "\n";
    } else if (language === "c" && (m = t.match(/^printf\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)\s*;/))) {
      if (/%(?!%)/.test(m[1].replace(/%%/g, ""))) return skipped.push(i + 1);
      output += unescapeText(m[1]).replace(/%%/g, "%");
    } else if (language === "java" && (m = t.match(/^System\.out\.(print|println)\s*\((.*)\)\s*;/))) {
      const v = m[2].match(literal);
      if (m[2].trim() && (!v || v[0].length !== m[2].length)) return skipped.push(i + 1);
      output += (v ? unescapeText(v[1] ?? v[2] ?? v[3]) : "") + (m[1] === "println" ? "\n" : "");
    } else if (/\b(print|printf|println)\b/.test(t)) {
      skipped.push(i + 1);
    }
  });
  return { output, skipped };
}

$("#runBtn").addEventListener("click", () => {
  const code = $("#detCode").value;
  if (!code.trim()) { toast("Type or paste some code first"); return; }
  const { output, skipped } = simulate(code, lang.detective);
  let shown = output || "(no output the simulator can read)";
  if (skipped.length) shown += `\n\n[Skipped line ${skipped.join(", ")}: variables and expressions are not supported]`;
  if (/\b(if|for|while)\b/.test(code)) shown += "\n[Note: conditions and loops are not executed]";
  $("#terminal").textContent = shown;
  const runs = store.get("cm_runs", []);
  runs.unshift({ id: Date.now(), language: lang.detective, code, output: shown });
  store.set("cm_runs", runs.slice(0, 50));
  renderHistory();
});

function renderHistory() {
  const q = $("#historySearch").value.trim().toLowerCase();
  const all = store.get("cm_runs", []);
  const runs = all.filter(r => `${LANGS[r.language]} ${r.code} ${r.output}`.toLowerCase().includes(q));
  $("#history").innerHTML = runs.map(r => `
    <li data-id="${Number(r.id)}">
      <div><code>${esc(r.code.split("\n")[0])}</code><small>${esc(LANGS[r.language] || "")}, ${new Date(r.id).toLocaleString()}</small></div>
      <button type="button" class="btn ghost" data-act="open">Open</button>
      <button type="button" class="btn ghost danger" data-act="delete">Delete</button>
    </li>`).join("") || `<li class="empty">${all.length ? "No runs match your search." : "No runs yet. Simulate some output to save one."}</li>`;
  $("#clearBtn").disabled = !all.length;
}
$("#historySearch").addEventListener("input", renderHistory);
$("#history").addEventListener("click", e => {
  const button = e.target.closest("button");
  if (!button) return;
  const id = Number(button.closest("li").dataset.id);
  const runs = store.get("cm_runs", []);
  if (button.dataset.act === "delete") {
    store.set("cm_runs", runs.filter(r => r.id !== id));
    renderHistory();
    return toast("Run deleted");
  }
  const run = runs.find(r => r.id === id);
  $(`.langs[data-group="detective"] [data-lang="${run.language}"]`).click();
  setCode($("#detCode"), run.code);
  $("#terminal").textContent = run.output;
  window.scrollTo(0, 0);
});
$("#clearBtn").addEventListener("click", () => {
  if (!confirm("Delete all saved runs?")) return;
  store.set("cm_runs", []);
  renderHistory();
  toast("History cleared");
});

/* ---------- Explainer ---------- */
const COMMON = [
  [/^[{}]\s*;?$/, () => "Opens or closes a block of code."],
  [/^return\b\s*(.*?);?$/, m => m[1] ? `Sends ${m[1]} back and ends the function.` : "Ends the function."],
  [/^break\b/, () => "Leaves the loop or switch immediately."],
  [/^continue\b/, () => "Skips to the next turn of the loop."]
];
const RULES = {
  python: [
    [/^#/, () => "A comment. Python ignores it; it is for people."],
    [/^(from|import)\s+(\w+)/, m => `Brings in the ${m[2]} module so you can use its tools.`],
    [/^def\s+(\w+)\((.*)\)/, m => `Creates a function called ${m[1]}${m[2] ? " that receives " + m[2] : ""}.`],
    [/^class\s+(\w+)/, m => `Defines a class called ${m[1]}.`],
    [/^for\s+(\w+)\s+in\s+(.+):/, m => `Repeats the indented lines once for each ${m[1]} in ${m[2]}.`],
    [/^while\s+(.+):/, m => `Repeats while ${m[1]} stays true.`],
    [/^if\s+(.+):/, m => `Runs the indented lines only if ${m[1]} is true.`],
    [/^elif\s+(.+):/, m => `If the earlier checks failed, checks whether ${m[1]}.`],
    [/^else\s*:/, () => "Runs when none of the conditions above were true."],
    [/^print\((.*)\)/, m => `Shows ${m[1] || "an empty line"} on the screen.`],
    [/^(\w+)\s*=\s*input\(/, m => `Waits for the user to type, then stores the text in ${m[1]}.`],
    [/^(\w+)\s*([+\-*/])=\s*(.+)/, m => `Updates ${m[1]} using ${m[2]} with ${m[3]}.`],
    [/^(\w+)\s*=(?!=)\s*(.+)/, m => `Stores ${m[2]} in the variable ${m[1]}.`]
  ],
  c: [
    [/^\/\//, () => "A comment. The compiler ignores it."],
    [/^#include\s*[<"](.+)[>"]/, m => `Includes ${m[1]} so you can use its functions.`],
    [/^(int|void)\s+main\s*\(/, () => "The starting point. The program begins running here."],
    [/^printf\s*\((.*)\)\s*;/, m => `Prints to the screen: ${m[1]}`],
    [/^scanf\s*\(/, () => "Reads what the user types and stores it at the given address."]
  ],
  java: [
    [/^\/\//, () => "A comment. The compiler ignores it."],
    [/^import\s+(.+);/, m => `Imports ${m[1]}.`],
    [/^(public\s+)?class\s+(\w+)/, m => `Defines the class ${m[2]}. Java code lives inside classes.`],
    [/^public\s+static\s+void\s+main/, () => "The starting point. The program begins running here."],
    [/^System\.out\.print(ln)?\s*\((.*)\)\s*;/, m => `Prints ${m[2] || "an empty line"}${m[1] ? " and moves to a new line" : ""}.`]
  ]
};
const TYPED = [
  [/^for\s*\((.*);(.*);(.*)\)/, m => `A loop. Start: ${m[1].trim()}. Continue while: ${m[2].trim()}. After each turn: ${m[3].trim()}.`],
  [/^if\s*\((.*)\)/, m => `Runs the block only if ${m[1]} is true.`],
  [/^(}\s*)?else\s+if\s*\((.*)\)/, m => `Otherwise, checks whether ${m[2]}.`],
  [/^(}\s*)?else\b/, () => "Runs when the condition above was false."],
  [/^while\s*\((.*)\)/, m => `Repeats while ${m[1]} stays true.`],
  [/^(int|float|double|char|long|boolean|String)(\[\])?\s+(\w+)\s*=\s*(.+);/, m => `Creates a ${m[1]} variable ${m[3]} and gives it the value ${m[4]}.`],
  [/^(int|float|double|char|long|boolean|String)\s+(\w+(\s*\[\w*\])?)\s*;/, m => `Declares a ${m[1]} variable ${m[2]}.`],
  [/^(\w+)(\+\+|--);/, m => `${m[2] === "++" ? "Adds 1 to" : "Subtracts 1 from"} ${m[1]}.`],
  [/^(\w+)\s*([+\-*/])=\s*(.+);/, m => `Updates ${m[1]} using ${m[2]} with ${m[3]}.`],
  [/^(\w+)\s*=\s*(.+);/, m => `Stores ${m[2]} in ${m[1]}.`]
];

function explainLine(line, language) {
  const text = line.trim();
  for (const [regex, say] of [...RULES[language], ...(language === "python" ? [] : TYPED), ...COMMON]) {
    const m = text.match(regex);
    if (m) return say(m);
  }
  return null;
}
$("#explainBtn").addEventListener("click", async () => {
  const code = $("#expCode").value;
  if (!code.trim()) return toast("Paste some code first");
  const btn = $("#explainBtn");
  const box = $("#explanation");
  btn.disabled = true;
  btn.textContent = "Explaining...";
  try {
    const res = await fetch("/api/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ language: LANGS[lang.explain], code })
    });
    if (!res.ok) throw new Error("Backend error");
    const data = await res.json();
    if (Array.isArray(data.explanation) && data.explanation.length) {
      box.innerHTML = data.explanation.map(item =>
        `<div class="pline"><i>${item.line}</i><pre>${esc(item.code) || " "}</pre><div class="note explain-note">${esc(item.note)}</div></div>`
      ).join("");
      box.hidden = false;
      return;
    }
  } catch (_) {
    // Fall back to local rule-based explanation if Flask is offline
  } finally {
    btn.disabled = false;
    btn.textContent = "Explain line by line";
  }
  box.innerHTML = code.split("\n").map((line, i) => {
    const said = line.trim() ? explainLine(line, lang.explain) ?? "No rule for this line yet. Try asking the Mentor." : "";
    return `<div class="pline"><i>${i + 1}</i><pre>${esc(line) || " "}</pre><div class="note explain-note">${esc(said)}</div></div>`;
  }).join("");
  box.hidden = false;
});
$("#expSampleBtn").addEventListener("click", () => { setCode($("#expCode"), CLEAN[lang.explain]); $("#explanation").hidden = true; });

/* ---------- Mentor ---------- */
function say(text, who) {
  const el = document.createElement("div");
  el.className = "msg " + who;
  el.textContent = text;
  $("#chat").append(el);
  $("#chat").scrollTop = $("#chat").scrollHeight;
  return el;
}
const PROMPTS = ["What is a variable?", "How does a for loop work?", "Why do I get an index out of range error?"];
$("#chips").innerHTML = PROMPTS.map(p => `<button type="button">${p}</button>`).join("");
$("#chips").addEventListener("click", e => {
  if (e.target.tagName !== "BUTTON") return;
  $("#question").value = e.target.textContent;
  $("#question").focus();
});
$("#question").addEventListener("keydown", e => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#askForm").requestSubmit(); }
});
$("#askForm").addEventListener("submit", async e => {
  e.preventDefault();
  const question = $("#question").value.trim();
  const button = $("#askForm button");
  if (!question || button.disabled) return;
  say(question, "you");
  $("#question").value = "";
  button.disabled = true;
  const reply = say("Thinking...", "mentor");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    const res = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ language: LANGS[lang.mentor], question }),
      signal: controller.signal
    });
    if (!res.ok) throw new Error("Server returned " + res.status);
    const data = await res.json();
    reply.textContent = data.answer || data.response || data.reply || "The server sent no answer.";
  } catch (error) {
    reply.classList.add("fail");
    reply.textContent = `Could not get an answer. Check that Flask is running and the route is ${API_URL}`;
    console.error(error);
  } finally {
    clearTimeout(timer);
    button.disabled = false;
  }
});

/* ---------- Practice ---------- */
// [question, code, options, index of correct option, explanation]
const BANK = {
  python: [
    ["What does this print?", "print(10 // 3)", ["3.33", "3", "1", "4"], 1, "// is floor division, so the decimal part is dropped."],
    ["Which one creates a list?", "", ["(1, 2)", "{1, 2}", "[1, 2]", "<1, 2>"], 2, "Square brackets create a list."],
    ["What does this print?", "x = [5, 6, 7]\nprint(x[1])", ["5", "6", "7", "Error"], 1, "Counting starts at 0, so index 1 is the second item."],
    ["How many times does the loop run?", "for i in range(2, 6):\n    print(i)", ["6", "5", "4", "3"], 2, "i takes 2, 3, 4 and 5. The end value is left out."],
    ["Which keyword defines a function?", "", ["func", "def", "function", "define"], 1, "Python functions start with def."],
    ["What is the type of input()'s result?", "", ["int", "float", "str", "It depends"], 2, "input() always returns text."]
  ],
  c: [
    ["Which header is needed for printf?", "", ["stdlib.h", "string.h", "stdio.h", "math.h"], 2, "stdio.h declares standard input and output."],
    ["What does this print?", 'int a = 7, b = 2;\nprintf("%d", a / b);', ["3.5", "3", "4", "2"], 1, "Dividing two ints gives an int."],
    ["What is the first index of an array?", "", ["0", "1", "-1", "You choose"], 0, "C arrays start at index 0."],
    ["Which reads an integer into n?", "", ['scanf("%d", n);', 'scanf("%d", &n);', 'scanf("%f", &n);', 'read(n);'], 1, "scanf needs the address of n."],
    ["What does % do between two ints?", "", ["Percentage", "Division", "Remainder", "Power"], 2, "% gives the remainder."],
    ["How does each C statement usually end?", "", [":", ";", ".", "A new line"], 1, "Statements end with a semicolon."]
  ],
  java: [
    ["Which prints a line of text?", "", ["print.line()", "System.out.println()", "console.log()", "echo()"], 1, "System.out.println prints and moves to a new line."],
    ["How should you compare two Strings?", "", ["a == b", "a = b", "a.equals(b)", "a.same(b)"], 2, "equals compares the text itself."],
    ["What does this print?", 'System.out.println("5" + 2);', ["7", "52", "Error", "5 2"], 1, "Adding to a String joins them."],
    ["Which keyword creates an object?", "", ["make", "object", "new", "create"], 2, "new creates an instance."],
    ["What is an array's length property?", "", ["arr.size()", "arr.length", "arr.length()", "len(arr)"], 1, "Arrays use length with no brackets."],
    ["Which type stores true or false?", "", ["int", "bit", "boolean", "bool"], 2, "Java calls it boolean."]
  ]
};
let quiz;
function startQuiz() {
  quiz = { language: lang.practice, index: 0, results: [] };
  renderQuestion();
}
function renderQuestion() {
  const list = BANK[quiz.language];
  if (quiz.index >= list.length) {
    const right = quiz.results.filter(Boolean).length;
    $("#quiz").innerHTML = `<h2>You got ${right} of ${list.length}</h2><p class="feedback">${right === list.length ? "Full marks." : "Try again to fix the ones you missed."}</p>
      <div class="row"><button type="button" class="btn primary" id="againBtn">Try again</button><a class="btn" href="#progress">See my progress</a></div>`;
    $("#againBtn").addEventListener("click", startQuiz);
    return;
  }
  const [q, code, options, answer, why] = list[quiz.index];
  $("#quiz").innerHTML = `
    <div class="dots" aria-label="Question ${quiz.index + 1} of ${list.length}">${list.map((_, i) =>
      `<span class="${i < quiz.results.length ? (quiz.results[i] ? "right" : "wrong") : i === quiz.index ? "now" : ""}"></span>`).join("")}</div>
    <h2>${esc(q)}</h2>${code ? `<pre>${esc(code)}</pre>` : ""}
    ${options.map((o, i) => `<button type="button" class="option" data-i="${i}"><b>${"ABCD"[i]}</b><span>${esc(o)}</span></button>`).join("")}
    <div class="after" aria-live="polite"></div>`;
  $$(".option", $("#quiz")).forEach(button => button.addEventListener("click", () => {
    const chosen = Number(button.dataset.i);
    const correct = chosen === answer;
    quiz.results.push(correct);
    const attempts = store.get("cm_attempts", []);
    attempts.push({ language: quiz.language, correct, time: Date.now() });
    store.set("cm_attempts", attempts);
    $$(".option", $("#quiz")).forEach((o, i) => {
      o.disabled = true;
      if (i === answer) o.classList.add("right");
    });
    if (!correct) button.classList.add("wrong");
    $(".dots span:nth-child(" + (quiz.index + 1) + ")").className = correct ? "right" : "wrong";
    $(".after").innerHTML = `<p class="feedback">${correct ? "Correct." : "Not quite."} ${esc(why)}</p><button type="button" class="btn primary">Next question</button>`;
    $(".after button").addEventListener("click", () => { quiz.index++; renderQuestion(); });
    $(".after button").focus();
  }));
}

/* ---------- Progress ---------- */
function stats() {
  const attempts = store.get("cm_attempts", []);
  const right = attempts.filter(a => a.correct).length;
  return { attempts, right, accuracy: attempts.length ? Math.round(right / attempts.length * 100) : 0 };
}
function renderDesk() {
  const { attempts, right } = stats();
  const runs = store.get("cm_runs", []).length;
  $("#deskSummary").textContent = attempts.length || runs
    ? `So far: ${right} of ${attempts.length} answers correct, ${runs} saved run${runs === 1 ? "" : "s"}.`
    : "A fresh page. Try one question or check one program to begin.";
}
function renderProgress() {
  const { attempts, right, accuracy } = stats();
  $("#resetBtn").disabled = !attempts.length;
  if (!attempts.length) {
    $("#progressBody").innerHTML = '<p class="empty">No answers yet. Your accuracy appears here after your first question.</p><a class="btn primary" href="#practice">Start practising</a>';
    return;
  }
  const meters = Object.entries(LANGS).map(([id, label]) => {
    const mine = attempts.filter(a => a.language === id);
    const ok = mine.filter(a => a.correct).length;
    const pct = mine.length ? Math.round(ok / mine.length * 100) : 0;
    return `<div class="meter"><b>${label}</b><div><span style="width:${pct}%"></span></div><small>${mine.length ? `${pct}% of ${mine.length}` : "Not tried"}</small></div>`;
  }).join("");
  const days = [...Array(7)].map((_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (6 - i));
    return { name: d.toLocaleDateString(undefined, { weekday: "short" }), count: attempts.filter(a => new Date(a.time).toDateString() === d.toDateString()).length };
  });
  const max = Math.max(1, ...days.map(d => d.count));
  $("#progressBody").innerHTML = `
    <p class="totals">You answered ${attempts.length} question${attempts.length === 1 ? "" : "s"}, got ${right} right, and your accuracy is ${accuracy}%.</p>
    <h2>By language</h2>${meters}
    <h2>Last 7 days</h2>
    <div class="week">${days.map(d => `<div><span>${d.count || ""}</span><i style="height:${d.count / max * 75}%"></i>${d.name}</div>`).join("")}</div>`;
}
$("#resetBtn").addEventListener("click", () => {
  if (!confirm("Delete all quiz progress?")) return;
  store.set("cm_attempts", []);
  renderProgress();
  toast("Progress reset");
});

/* ---------- Theme ---------- */
function setTheme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $("#themeBtn").textContent = dark ? "Day mode" : "Night mode";
  $("#themeBtn").setAttribute("aria-pressed", dark);
}
$("#themeBtn").addEventListener("click", () => {
  const dark = document.documentElement.dataset.theme !== "dark";
  setTheme(dark);
  store.set("cm_dark", dark);
});

/* ---------- Command palette ---------- */
let active = 0;
function renderPalette() {
  const q = $("#paletteInput").value.toLowerCase();
  const matches = Object.entries(VIEWS).filter(([, name]) => name.toLowerCase().includes(q));
  active = Math.min(active, Math.max(0, matches.length - 1));
  $("#paletteList").innerHTML = matches.map(([id, name], i) => `<li><button type="button" data-id="${id}" class="${i === active ? "active" : ""}">${name}</button></li>`).join("") || "<li>No tool by that name.</li>";
}
function openPalette() {
  if ($("#palette").open) return;
  $("#paletteInput").value = "";
  active = 0;
  renderPalette();
  $("#palette").showModal();
}
function go(id) { $("#palette").close(); location.hash = id; }
$("#paletteBtn").addEventListener("click", openPalette);
$("#paletteInput").addEventListener("input", renderPalette);
$("#paletteInput").addEventListener("keydown", e => {
  const items = $$("#paletteList button");
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    active = (active + (e.key === "ArrowDown" ? 1 : -1) + items.length) % (items.length || 1);
    renderPalette();
  }
  if (e.key === "Enter" && items[active]) { e.preventDefault(); go(items[active].dataset.id); }
});
$("#paletteList").addEventListener("click", e => { if (e.target.dataset.id) go(e.target.dataset.id); });
document.addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openPalette(); }
});

/* ---------- Start ---------- */
setTheme(store.get("cm_dark", matchMedia("(prefers-color-scheme: dark)").matches));
window.addEventListener("hashchange", route);
route();
renderHistory();
startQuiz();
say("Hello. Pick a language and ask me what is confusing you.", "mentor");
