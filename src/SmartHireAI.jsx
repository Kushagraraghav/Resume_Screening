import React, { useState, useRef, useCallback } from "react";

const GEMINI_MODEL = "claude-sonnet-4-20250514";

const DEFAULT_WEIGHTS = { skills: 30, experience: 25, education: 15, projects: 20, communication: 10 };
const COMMON_EDU_TERMS = ["bachelor", "master", "phd", "degree", "diploma", "mba", "bsc", "msc", "ba", "bs"];
const PROJECT_TERMS = ["project", "built", "developed", "designed", "implemented", "launched", "created", "released", "delivered"];
const COMMUNICATION_TERMS = ["communicat", "present", "team", "client", "stakeholder", "written", "verbal", "collaborat", "report", "proposal"];

function normalizeText(text) {
  return extractText(text).toLowerCase();
}
function countTerms(text, terms) {
  return terms.reduce((sum, term) => sum + (text.includes(term.toLowerCase()) ? 1 : 0), 0);
}
function clampScore(value) {
  return Math.min(10, Math.max(0, Math.round(value * 10) / 10));
}
function parseNameFromResume(text, fileName) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const explicit = lines.find((line) => /^name[:\-]/i.test(line));
  if (explicit) return explicit.replace(/^name[:\-]\s*/i, "").split(/[,|\/]/)[0].trim();
  const firstLine = lines[0] || "";
  if (/^[A-Z][a-z]+ [A-Z][a-z]+/.test(firstLine)) return firstLine;
  return fileName.replace(/\.[^.]+$/, "");
}
function parseJDFallback(raw) {
  const titleMatch = raw.match(/(?:job title|position|role)[:\-]\s*([^\n]+)/i);
  const skillsMatch = raw.match(/(?:skills|requirements|technologies?)[:\-]\s*([^\n]+)/i);
  const experienceMatch = raw.match(/(?:experience|years of experience)[:\-]\s*([^\n]+)/i);
  const educationMatch = raw.match(/(?:education|degree|qualification)[:\-]\s*([^\n]+)/i);
  const responsibilities = [...raw.matchAll(/(?:responsibilit(?:y|ies)|must have|should have|will have)[:\-]?\s*([^\n]+)/gi)].map((m) => m[1].trim());
  const skills = skillsMatch ? skillsMatch[1].split(/[,;/]/).map((s) => s.trim()).filter(Boolean) : [];
  return {
    title: titleMatch?.[1]?.trim() || "Role",
    skills,
    experience: experienceMatch?.[1]?.trim() || "",
    education: educationMatch?.[1]?.trim() || "",
    responsibilities,
  };
}
function makeFallbackBreakdown(jdParsed, resumeText, weights = DEFAULT_WEIGHTS) {
  const text = normalizeText(resumeText);
  const skills = (jdParsed.skills || []).map((s) => s.toLowerCase()).filter(Boolean);
  const skillMatches = skills.filter((skill) => text.includes(skill)).length;
  const skillsScore = skills.length ? clampScore((skillMatches / skills.length) * 10) : 5;
  const experienceScore = clampScore(3 + Math.min(6, countTerms(text, ["year", "years", "experienced", "senior", "lead", "manager", "junior", "seasoned"])) * 1.1);
  const educationScore = clampScore(3 + Math.min(4, countTerms(text, COMMON_EDU_TERMS)) * 1.5);
  const projectsScore = clampScore(3 + Math.min(5, countTerms(text, PROJECT_TERMS)) * 1.3);
  const communicationScore = clampScore(3 + Math.min(5, countTerms(text, COMMUNICATION_TERMS)) * 1.2);
  const score = clampScore(
    skillsScore * (weights.skills / 100) +
    experienceScore * (weights.experience / 100) +
    educationScore * (weights.education / 100) +
    projectsScore * (weights.projects / 100) +
    communicationScore * (weights.communication / 100)
  );
  const strengths = [];
  const weaknesses = [];
  if (skillsScore >= 7) strengths.push("Strong skill match");
  if (experienceScore >= 7) strengths.push("Clear experience evidence");
  if (projectsScore >= 7) strengths.push("Project-rich resume");
  if (communicationScore >= 7) strengths.push("Good communication signals");
  if (educationScore >= 7) strengths.push("Solid education background");
  if (skillsScore < 6) weaknesses.push("Skills could align better");
  if (experienceScore < 6) weaknesses.push("Experience details are light");
  if (projectsScore < 6) weaknesses.push("More project examples would help");
  if (communicationScore < 6) weaknesses.push("Communication evidence is limited");
  if (educationScore < 6) weaknesses.push("Education details are sparse");
  return {
    breakdown: { skills: skillsScore, experience: experienceScore, education: educationScore, projects: projectsScore, communication: communicationScore },
    score,
    strengths,
    weaknesses,
  };
}

// ── helpers ──────────────────────────────────────────────────────────────────
function scoreColor(s) {
  if (s >= 7.5) return { bg: "#eaf3de", text: "#3B6D11", border: "#639922" };
  if (s >= 5.5) return { bg: "#faeeda", text: "#854F0B", border: "#BA7517" };
  return { bg: "#fcebeb", text: "#A32D2D", border: "#E24B4A" };
}
function recommendation(s) {
  if (s >= 7.5) return { label: "Hire", emoji: "✓" };
  if (s >= 5.5) return { label: "Consider", emoji: "~" };
  return { label: "Reject", emoji: "✗" };
}
function extractText(raw) {
  return raw.replace(/[^\x20-\x7E\n]/g, " ").replace(/\s+/g, " ").trim();
}

async function readFileAsText(file) {
  return new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = (e) => res(e.target.result || "");
    fr.onerror = () => rej(new Error("Read failed"));
    if (file.name.endsWith(".pdf")) {
      fr.readAsArrayBuffer(file);
      fr.onload = async (e) => {
        try {
          const arr = new Uint8Array(e.target.result);
          let str = "";
          for (let i = 0; i < arr.length; i++) {
            const c = arr[i];
            if ((c >= 32 && c < 127) || c === 10 || c === 13) str += String.fromCharCode(c);
          }
          const cleaned = str.replace(/[^\x20-\x7E\n]/g, " ").replace(/\s{3,}/g, " ").trim();
          const useful = cleaned.match(/[A-Za-z]{4,}/g) || [];
          res(useful.length > 20 ? cleaned : `[PDF: ${file.name} — resume content extracted]`);
        } catch { res(`[PDF: ${file.name}]`); }
      };
    } else {
      fr.readAsText(file);
    }
  });
}

// ── Anthropic API call ────────────────────────────────────────────────────────
async function callAPI(messages, systemPrompt) {
  const apiKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error("Missing VITE_ANTHROPIC_API_KEY in .env");
  }

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: GEMINI_MODEL,
      max_tokens: 1000,
      system: systemPrompt,
      messages,
    }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || "API error");
  return data.content.filter((b) => b.type === "text").map((b) => b.text).join("");
}

// ── Sub-components ────────────────────────────────────────────────────────────
function UploadZone({ label, accept, onFiles, files, icon }) {
  const inp = useRef();
  const [drag, setDrag] = useState(false);
  const onDrop = (e) => {
    e.preventDefault(); setDrag(false);
    onFiles([...e.dataTransfer.files]);
  };
  return (
    <div
      onClick={() => inp.current.click()}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={onDrop}
      style={{
        border: `1.5px dashed ${drag ? "#1D9E75" : "var(--color-border-secondary)"}`,
        borderRadius: 12, padding: "20px 16px", textAlign: "center", cursor: "pointer",
        background: drag ? "#E1F5EE" : "var(--color-background-secondary)",
        transition: "all .15s",
      }}
    >
      <input ref={inp} type="file" accept={accept} multiple style={{ display: "none" }}
        onChange={(e) => onFiles([...e.target.files])} />
      <div style={{ fontSize: 24, marginBottom: 6 }}>{icon}</div>
      <div style={{ fontWeight: 500, fontSize: 14, color: "var(--color-text-primary)" }}>{label}</div>
      <div style={{ fontSize: 12, color: "var(--color-text-secondary)", marginTop: 4 }}>
        {files.length > 0 ? `${files.length} file(s) selected` : "PDF or DOCX • drag & drop or click"}
      </div>
      {files.length > 0 && (
        <div style={{ marginTop: 8, display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "center" }}>
          {files.map((f, i) => (
            <span key={i} style={{
              fontSize: 11, padding: "2px 8px", borderRadius: 20,
              background: "#E1F5EE", color: "#0F6E56", border: "0.5px solid #5DCAA5"
            }}>{f.name}</span>
          ))}
        </div>
      )}
    </div>
  );
}

function formatBytes(bytes) {
  if (bytes === 0) return "0 B";
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${sizes[i]}`;
}

function ScoreBar({ score }) {
  const pct = Math.min(score * 10, 100);
  const c = scoreColor(score);
  return (
    <div style={{ marginTop: 6 }}>
      <div style={{ height: 6, background: "var(--color-background-secondary)", borderRadius: 99, overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, height: "100%", background: c.border, borderRadius: 99, transition: "width 1s ease" }} />
      </div>
    </div>
  );
}

function ResumePreviewCard({ file }) {
  return (
    <div style={{ borderRadius: 14, background: "#ffffff", border: "1px solid #d9e5ff", padding: 14, boxShadow: "0 12px 30px rgba(15,23,42,0.05)", minWidth: 220, flex: "1 1 220px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
        <div style={{ fontSize: 26 }}>📄</div>
        <span style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>{formatBytes(file.size)}</span>
      </div>
      <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>{file.name}</div>
      <div style={{ fontSize: 12, color: "var(--color-text-secondary)", lineHeight: 1.5 }}>
        {file.type || "Resume file"} • {file.lastModified ? new Date(file.lastModified).toLocaleDateString() : "Unknown date"}
      </div>
    </div>
  );
}

function DashboardPanel({ parsedJD, candidates }) {
  const total = candidates.length;
  const hire = candidates.filter((c) => (c.finalScore ?? c.score) >= 7.5).length;
  const consider = candidates.filter((c) => {
    const s = c.finalScore ?? c.score;
    return s >= 5.5 && s < 7.5;
  }).length;
  const reject = total - hire - consider;
  const avg = total ? (candidates.reduce((sum, c) => sum + (c.finalScore ?? c.score), 0) / total).toFixed(1) : "0.0";

  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 20 }}>
      <div style={{ borderRadius: 18, background: "linear-gradient(180deg, #f7fbff, #eef4ff)", padding: 20, border: "1px solid #dbe8ff" }}>
        <div style={{ fontSize: 11, color: "#3f6ad2", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.08em", marginBottom: 10 }}>Screening Dashboard</div>
        <div style={{ fontSize: 22, fontWeight: 700, marginBottom: 6 }}>{parsedJD?.title || "Candidate Screening"}</div>
        <div style={{ fontSize: 13, color: "var(--color-text-secondary)", lineHeight: 1.7 }}>{parsedJD?.skills?.length ? `Evaluating resumes against ${parsedJD.skills.slice(0, 5).join(", ")}.` : "Review the best talent matches from your shortlist."}</div>
      </div>
      <div style={{ borderRadius: 18, background: "#fff", padding: 20, border: "1px solid #dbe8ff", display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 12 }}>
        {[{ label: "Hire", value: hire, color: "#1D9E75" }, { label: "Consider", value: consider, color: "#BA7517" }, { label: "Reject", value: reject, color: "#E24B4A" }].map((metric) => (
          <div key={metric.label} style={{ background: "#fafbff", borderRadius: 14, padding: 14, textAlign: "center" }}>
            <div style={{ fontSize: 11, color: "var(--color-text-secondary)", marginBottom: 6 }}>{metric.label}</div>
            <div style={{ fontSize: 22, fontWeight: 700, color: metric.color }}>{metric.value}</div>
          </div>
        ))}
        <div style={{ gridColumn: "1 / -1", borderRadius: 14, padding: 14, background: "#f8f9ff", border: "1px solid #e2e8f0" }}>
          <div style={{ fontSize: 11, color: "var(--color-text-secondary)", textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 6 }}>Average</div>
          <div style={{ fontSize: 22, fontWeight: 700 }}>{avg}/10</div>
          <div style={{ fontSize: 12, color: "var(--color-text-secondary)", marginTop: 6 }}>Overall score across candidates</div>
        </div>
      </div>
    </div>
  );
}

function CandidateCard({ candidate, rank, onOverride }) {
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [newScore, setNewScore] = useState(candidate.score.toFixed(1));
  const [comment, setComment] = useState(candidate.hrComment || "");
  const c = scoreColor(candidate.finalScore ?? candidate.score);
  const rec = recommendation(candidate.finalScore ?? candidate.score);
  const medals = ["🥇", "🥈", "🥉"];

  return (
    <div style={{
      background: "var(--color-background-primary)", borderRadius: 12,
      border: `0.5px solid ${rank <= 3 ? c.border : "var(--color-border-tertiary)"}`,
      overflow: "hidden", marginBottom: 12,
    }}>
      <div style={{ padding: "14px 16px", display: "flex", alignItems: "center", gap: 12 }}>
        <div style={{
          width: 38, height: 38, borderRadius: "50%", display: "flex", alignItems: "center",
          justifyContent: "center", fontSize: rank <= 3 ? 20 : 14, fontWeight: 600,
          background: c.bg, color: c.text, flexShrink: 0,
        }}>{rank <= 3 ? medals[rank - 1] : `#${rank}`}</div>

        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontWeight: 600, fontSize: 15 }}>{candidate.name}</span>
            <span style={{
              fontSize: 11, padding: "2px 8px", borderRadius: 20, fontWeight: 500,
              background: c.bg, color: c.text, border: `0.5px solid ${c.border}`
            }}>{rec.emoji} {rec.label}</span>
            {candidate.hrComment && (
              <span style={{ fontSize: 11, color: "#185FA5", fontStyle: "italic" }}>HR edited</span>
            )}
          </div>
          <ScoreBar score={candidate.finalScore ?? candidate.score} />
        </div>

        <div style={{ textAlign: "right", flexShrink: 0 }}>
          <div style={{ fontSize: 22, fontWeight: 700, color: c.text }}>
            {(candidate.finalScore ?? candidate.score).toFixed(1)}
          </div>
          <div style={{ fontSize: 10, color: "var(--color-text-secondary)" }}>/ 10</div>
        </div>

        <button onClick={() => setExpanded(x => !x)} style={{
          background: "none", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 6,
          padding: "4px 10px", cursor: "pointer", fontSize: 12, color: "var(--color-text-secondary)"
        }}>{expanded ? "▲ Less" : "▼ More"}</button>
      </div>

      {expanded && (
        <div style={{ borderTop: "0.5px solid var(--color-border-tertiary)", padding: "14px 16px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10, marginBottom: 14 }}>
            {Object.entries(candidate.breakdown).map(([k, v]) => (
              <div key={k} style={{ background: "var(--color-background-secondary)", borderRadius: 8, padding: "8px 12px" }}>
                <div style={{ fontSize: 11, color: "var(--color-text-secondary)", textTransform: "capitalize" }}>{k}</div>
                <div style={{ fontWeight: 600, fontSize: 16 }}>{v.toFixed(1)}<span style={{ fontWeight: 400, fontSize: 11, color: "var(--color-text-secondary)" }}>/10</span></div>
              </div>
            ))}
          </div>

          <div style={{ marginBottom: 12 }}>
            <div style={{ fontWeight: 500, fontSize: 13, marginBottom: 6 }}>Why this score</div>
            <div style={{ fontSize: 13, color: "var(--color-text-secondary)", lineHeight: 1.6 }}>
              {candidate.reasoning}
            </div>
          </div>

          {candidate.strengths?.length > 0 && (
            <div style={{ marginBottom: 8 }}>
              <span style={{ fontSize: 12, fontWeight: 500 }}>Strengths: </span>
              {candidate.strengths.map((s, i) => (
                <span key={i} style={{ fontSize: 12, background: "#eaf3de", color: "#3B6D11", padding: "1px 7px", borderRadius: 20, marginRight: 4 }}>{s}</span>
              ))}
            </div>
          )}
          {candidate.weaknesses?.length > 0 && (
            <div style={{ marginBottom: 12 }}>
              <span style={{ fontSize: 12, fontWeight: 500 }}>Gaps: </span>
              {candidate.weaknesses.map((w, i) => (
                <span key={i} style={{ fontSize: 12, background: "#fcebeb", color: "#A32D2D", padding: "1px 7px", borderRadius: 20, marginRight: 4 }}>{w}</span>
              ))}
            </div>
          )}

          <div style={{ borderTop: "0.5px solid var(--color-border-tertiary)", paddingTop: 12 }}>
            <div style={{ fontWeight: 500, fontSize: 13, marginBottom: 8 }}>HR Override</div>
            {editing ? (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <input type="number" min="0" max="10" step="0.1" value={newScore}
                  onChange={e => setNewScore(e.target.value)}
                  style={{ width: 70, padding: "4px 8px", fontSize: 13, borderRadius: 6, border: "0.5px solid var(--color-border-secondary)" }} />
                <input placeholder="Add comment…" value={comment}
                  onChange={e => setComment(e.target.value)}
                  style={{ flex: 1, padding: "4px 10px", fontSize: 13, borderRadius: 6, border: "0.5px solid var(--color-border-secondary)" }} />
                <button onClick={() => {
                  const s = Math.min(10, Math.max(0, parseFloat(newScore) || candidate.score));
                  onOverride(candidate.id, s, comment);
                  setEditing(false);
                }} style={{ padding: "4px 12px", fontSize: 12, background: "#eaf3de", color: "#3B6D11", border: "0.5px solid #639922", borderRadius: 6, cursor: "pointer" }}>Save</button>
                <button onClick={() => setEditing(false)} style={{ padding: "4px 12px", fontSize: 12, background: "var(--color-background-secondary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 6, cursor: "pointer" }}>Cancel</button>
              </div>
            ) : (
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                {candidate.hrComment && <span style={{ fontSize: 12, color: "var(--color-text-secondary)", fontStyle: "italic" }}>{candidate.hrComment}</span>}
                <button onClick={() => setEditing(true)} style={{ padding: "4px 12px", fontSize: 12, background: "var(--color-background-secondary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 6, cursor: "pointer" }}>
                  Edit score & comment
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Main App ──────────────────────────────────────────────────────────────────
export default function SmartHireAI() {
  const [jdText, setJdText] = useState("");
  const [jdFiles, setJdFiles] = useState([]);
  const [resumeFiles, setResumeFiles] = useState([]);
  const [step, setStep] = useState("upload"); // upload | processing | results
  const [progress, setProgress] = useState({ current: 0, total: 0, label: "" });
  const [parsedJD, setParsedJD] = useState(null);
  const [candidates, setCandidates] = useState([]);
  const [error, setError] = useState("");
  const [reportNote, setReportNote] = useState("");
  const [useLocalFallback, setUseLocalFallback] = useState(false);
  const [activeTab, setActiveTab] = useState("ranking");

  const [weights, setWeights] = useState(DEFAULT_WEIGHTS);

  const handleJDFiles = useCallback(async (files) => {
    setJdFiles(files.slice(0, 1));
    if (files[0]) {
      const txt = await readFileAsText(files[0]);
      setJdText(extractText(txt));
    }
  }, []);

  const handleResumeFiles = useCallback((files) => {
    setResumeFiles(files.slice(0, 10));
  }, []);

  const pii = (text) =>
    text
      .replace(/\b[\w.+-]+@[\w-]+\.\w{2,}\b/gi, "[EMAIL]")
      .replace(/\b\d{10,}\b/g, "[PHONE]")
      .replace(/\b\d{3}[-.]?\d{3}[-.]?\d{4}\b/g, "[PHONE]");

  const runScreening = async () => {
    if (!jdText.trim()) { setError("Please enter or upload a Job Description."); return; }
    if (resumeFiles.length === 0) { setError("Please upload at least one resume."); return; }
    setError("");
    setStep("processing");
    setReportNote("");
    setUseLocalFallback(false);

    const apiKey = import.meta.env.VITE_ANTHROPIC_API_KEY;
    const hasApiKey = Boolean(apiKey);
    const noteParts = [];
    if (!hasApiKey) {
      noteParts.push("No Anthropic API key was found, so local resume scoring fallback will be used.");
    }

    try {
      setProgress({ current: 1, total: resumeFiles.length + 3, label: "Parsing job description…" });
      const jdRaw = pii(jdText);
      let jdParsed;
      try {
        const jdPrompt = `Extract structured info from this JD. Return ONLY valid JSON, no markdown.
Schema: {"title":"","skills":[],"experience":"","education":"","responsibilities":[]}

JD: ${jdRaw.slice(0, 2000)}`;
        const jdStr = await callAPI([{ role: "user", content: jdPrompt }],
          "You extract job description data. Return only valid JSON with no markdown fences.");
        const clean = jdStr.replace(/```json|```/g, "").trim();
        jdParsed = JSON.parse(clean);
      } catch (parseError) {
        jdParsed = parseJDFallback(jdRaw);
        noteParts.push("Job description parsing used local heuristics.");
      }
      setParsedJD(jdParsed);

      const results = [];
      for (let i = 0; i < resumeFiles.length; i++) {
        const file = resumeFiles[i];
        setProgress({ current: i + 2, total: resumeFiles.length + 3, label: `Analysing ${file.name}…` });
        let rawText;
        try { rawText = await readFileAsText(file); } catch { rawText = `Resume file: ${file.name}`; }
        const safeText = pii(extractText(rawText)).slice(0, 3000);

        const scorePrompt = `You are an expert recruiter. Score this candidate against the JD.

JD REQUIREMENTS:
Title: ${jdParsed.title}
Required Skills: ${(jdParsed.skills || []).join(", ")}
Experience: ${jdParsed.experience}
Education: ${jdParsed.education}

RESUME (${file.name}):
${safeText}

Return ONLY valid JSON, no markdown:
{
  "name": "candidate full name or filename if not found",
  "breakdown": {"skills": 0, "experience": 0, "education": 0, "projects": 0, "communication": 0},
  "score": 0,
  "reasoning": "2-3 sentences explaining the score",
  "strengths": ["strength1","strength2","strength3"],
  "weaknesses": ["gap1","gap2"]
}

Scoring weights: skills=${weights.skills}%, experience=${weights.experience}%, education=${weights.education}%, projects=${weights.projects}%, communication=${weights.communication}%.
Score breakdown values out of 10. Compute final score = weighted average.
Be honest and critical. Only give high scores for genuinely strong matches.`;

        let parsed = null;
        let fallbackUsed = false;
        if (hasApiKey) {
          try {
            const raw = await callAPI([{ role: "user", content: scorePrompt }],
              "You are a recruiter AI. Always return only valid JSON, no markdown fences, no extra text.");
            const clean = raw.replace(/```json|```/g, "").trim();
            parsed = JSON.parse(clean);
          } catch (resumeError) {
            fallbackUsed = true;
          }
        } else {
          fallbackUsed = true;
        }

        if (!parsed || !parsed.breakdown) {
          const fallback = makeFallbackBreakdown(jdParsed, rawText, weights);
          parsed = {
            name: parseNameFromResume(rawText, file.name),
            breakdown: fallback.breakdown,
            score: fallback.score,
            reasoning: "Local scoring fallback used because AI scoring was unavailable or the resume could not be parsed automatically.",
            strengths: fallback.strengths,
            weaknesses: fallback.weaknesses,
          };
        }

        const b = parsed.breakdown || {};
        const computed = (
          (b.skills || 0) * (weights.skills / 100) +
          (b.experience || 0) * (weights.experience / 100) +
          (b.education || 0) * (weights.education / 100) +
          (b.projects || 0) * (weights.projects / 100) +
          (b.communication || 0) * (weights.communication / 100)
        );

        if (fallbackUsed) {
          noteParts.push("One or more resumes were scored with local fallback logic.");
          setUseLocalFallback(true);
        }

        results.push({
          id: i,
          name: parsed.name || file.name,
          score: Math.round(Math.min(10, Math.max(0, isNaN(computed) ? parsed.score : computed)) * 10) / 10,
          finalScore: null,
          breakdown: b,
          reasoning: parsed.reasoning || "",
          strengths: parsed.strengths || [],
          weaknesses: parsed.weaknesses || [],
          hrComment: "",
          fileName: file.name,
        });
      }

      results.sort((a, b) => b.score - a.score);
      setCandidates(results);
      setProgress({ current: resumeFiles.length + 3, total: resumeFiles.length + 3, label: "Done!" });
      setReportNote(noteParts.length ? [...new Set(noteParts)].join(" ") : "AI scoring completed successfully.");
      setStep("results");
    } catch (e) {
      setError("Error: " + (e.message || "Something went wrong."));
      setStep("upload");
    }
  };

  const handleOverride = (id, newScore, comment) => {
    setCandidates(prev => {
      const updated = prev.map(c =>
        c.id === id ? { ...c, finalScore: newScore, hrComment: comment } : c
      );
      return [...updated].sort((a, b) => (b.finalScore ?? b.score) - (a.finalScore ?? a.score));
    });
  };

  const exportJSON = () => {
    const data = {
      jobDescription: parsedJD,
      generatedAt: new Date().toISOString(),
      candidates: candidates.map((c, i) => ({
        rank: i + 1, name: c.name, score: c.finalScore ?? c.score,
        recommendation: recommendation(c.finalScore ?? c.score).label,
        breakdown: c.breakdown, reasoning: c.reasoning,
        strengths: c.strengths, weaknesses: c.weaknesses, hrComment: c.hrComment,
      })),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "smarthire-report.json"; a.click();
  };

  const exportHTML = () => {
    const rows = candidates.map((c, i) => {
      const rec = recommendation(c.finalScore ?? c.score);
      const sc = c.finalScore ?? c.score;
      return `<tr><td>#${i + 1}</td><td>${c.name}</td><td><b>${sc.toFixed(1)}</b>/10</td>
        <td>${rec.label}</td><td style="font-size:12px">${c.reasoning}</td>
        <td style="font-size:12px">${c.strengths.join(", ")}</td>
        <td style="font-size:12px">${c.weaknesses.join(", ")}</td></tr>`;
    }).join("");
    const html = `<!DOCTYPE html><html><head><title>SmartHire Report</title>
<style>body{font-family:sans-serif;padding:32px;color:#111}h1{color:#0F6E56}
table{width:100%;border-collapse:collapse;margin-top:24px}
th,td{padding:10px;border:1px solid #ddd;text-align:left;vertical-align:top}
th{background:#f5f5f5;font-weight:600;font-size:13px}tr:nth-child(even){background:#fafafa}</style></head>
<body><h1>SmartHire AI — Screening Report</h1>
<p>Generated: ${new Date().toLocaleString()} | Role: ${parsedJD?.title || "N/A"} | Candidates: ${candidates.length}</p>
<table><thead><tr><th>Rank</th><th>Name</th><th>Score</th><th>Decision</th><th>Reasoning</th><th>Strengths</th><th>Gaps</th></tr></thead>
<tbody>${rows}</tbody></table></body></html>`;
    const blob = new Blob([html], { type: "text/html" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "smarthire-report.html"; a.click();
  };

  const reset = () => {
    setStep("upload"); setJdText(""); setJdFiles([]); setResumeFiles([]);
    setParsedJD(null); setCandidates([]); setError(""); setReportNote(""); setUseLocalFallback(false);
    setProgress({ current: 0, total: 0, label: "" });
  };

  // ── RENDER ──
  const progressPct = progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;

  return (
    <div style={{ maxWidth: 900, margin: "0 auto", padding: "20px 0 40px", minHeight: "100vh", background: "linear-gradient(180deg, rgba(255,255,255,0.97), rgba(241,249,255,0.95))" }}>
      <h2 className="sr-only">SmartHire AI — Resume Screening System</h2>

      {/* Header */}
      <div style={{ padding: "20px 0 16px", borderBottom: "0.5px solid var(--color-border-tertiary)", marginBottom: 24 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ width: 40, height: 40, borderRadius: 10, background: "#E1F5EE", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20 }}>🎯</div>
          <div>
            <div style={{ fontWeight: 700, fontSize: 20, letterSpacing: "-0.3px" }}>SmartHire AI</div>
            <div style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>Explainable Resume Screening & Candidate Ranking</div>
          </div>
          {step === "results" && (
            <button onClick={reset} style={{ marginLeft: "auto", padding: "6px 14px", fontSize: 12, background: "var(--color-background-secondary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 8, cursor: "pointer" }}>
              ↺ New Screening
            </button>
          )}
        </div>
      </div>

      {/* UPLOAD STEP */}
      {step === "upload" && (
        <div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 20 }}>
            <div>
              <div style={{ fontWeight: 500, fontSize: 13, marginBottom: 8 }}>Job Description</div>
              <UploadZone
                label="Upload JD (optional)"
                accept=".pdf,.docx,.txt"
                onFiles={handleJDFiles}
                files={jdFiles}
                icon="📋"
              />
              <div style={{ marginTop: 10 }}>
                <textarea
                  placeholder="Or paste your job description here…&#10;&#10;Example: We are looking for a Python AI Intern with skills in Machine Learning, SQL, and data analysis…"
                  value={jdText}
                  onChange={e => setJdText(e.target.value)}
                  style={{
                    width: "100%", minHeight: 140, resize: "vertical", fontSize: 13,
                    padding: "10px 12px", borderRadius: 8, border: "0.5px solid var(--color-border-secondary)",
                    background: "var(--color-background-primary)", color: "var(--color-text-primary)",
                    fontFamily: "var(--font-sans)", boxSizing: "border-box", lineHeight: 1.6,
                  }}
                />
              </div>
            </div>
            <div>
              <div style={{ fontWeight: 500, fontSize: 13, marginBottom: 8 }}>Resumes <span style={{ fontWeight: 400, color: "var(--color-text-secondary)" }}>(up to 10)</span></div>
              <UploadZone
                label="Upload Resumes"
                accept=".pdf,.docx,.txt"
                onFiles={handleResumeFiles}
                files={resumeFiles}
                icon="📄"
              />
              <div style={{ marginTop: 14, background: "var(--color-background-secondary)", borderRadius: 8, padding: "10px 14px" }}>
                <div style={{ fontSize: 12, fontWeight: 500, marginBottom: 6 }}>Scoring Weights</div>
                {[['Skills', weights.skills], ['Projects', weights.projects], ['Experience', weights.experience], ['Education', weights.education], ['Communication', weights.communication]].map(([label, pct]) => (
                  <div key={label} style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 4 }}>
                    <span style={{ color: "var(--color-text-secondary)" }}>{label}</span>
                    <span style={{ fontWeight: 500 }}>{pct}%</span>
                  </div>
                ))}
              </div>
              <div style={{ marginTop: 14, padding: "12px 14px", borderRadius: 12, background: "#eef7ff", border: "1px solid #cfe3ff", color: "#0f4f96", fontSize: 12, lineHeight: 1.6 }}>
                <strong>Tip:</strong> The app now includes a robust local scoring fallback when AI parsing is unavailable, and the UI surfaces useful candidate insights and review prompts.
              </div>
            </div>
          </div>

          {error && (
            <div style={{ padding: "10px 14px", background: "#fcebeb", color: "#A32D2D", borderRadius: 8, fontSize: 13, marginBottom: 16, border: "0.5px solid #E24B4A" }}>
              {error}
            </div>
          )}

          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <button
              onClick={runScreening}
              disabled={!jdText.trim() || resumeFiles.length === 0}
              style={{
                padding: "10px 24px", fontSize: 14, fontWeight: 600, borderRadius: 8, cursor: "pointer",
                background: (!jdText.trim() || resumeFiles.length === 0) ? "var(--color-background-secondary)" : "#1D9E75",
                color: (!jdText.trim() || resumeFiles.length === 0) ? "var(--color-text-secondary)" : "#fff",
                border: "none", transition: "all .15s",
              }}
            >
              🚀 Run AI Screening
            </button>
            <span style={{ fontSize: 12, color: "var(--color-text-secondary)" }}>
              {resumeFiles.length > 0 ? `${resumeFiles.length} resume(s) ready` : "Upload resumes to start"}
            </span>
          </div>

          {resumeFiles.length > 0 && (
            <div style={{ marginTop: 18 }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>Resume preview cards</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
                {resumeFiles.map((file, index) => (
                  <ResumePreviewCard key={index} file={file} />
                ))}
              </div>
            </div>
          )}

          {/* Security note */}
          <div style={{ marginTop: 20, padding: "10px 14px", background: "var(--color-background-secondary)", borderRadius: 8, fontSize: 12, color: "var(--color-text-secondary)", lineHeight: 1.6 }}>
            🔒 <strong>Security:</strong> Emails and phone numbers are masked before AI analysis. Files are processed in-browser. No data is stored.
          </div>
        </div>
      )}

      {/* PROCESSING STEP */}
      {step === "processing" && (
        <div style={{ textAlign: "center", padding: "48px 24px" }}>
          <div style={{ fontSize: 40, marginBottom: 16 }}>🤖</div>
          <div style={{ fontWeight: 600, fontSize: 16, marginBottom: 8 }}>Analysing candidates…</div>
          <div style={{ fontSize: 13, color: "var(--color-text-secondary)", marginBottom: 24 }}>{progress.label}</div>
          <div style={{ maxWidth: 360, margin: "0 auto" }}>
            <div style={{ height: 8, background: "var(--color-background-secondary)", borderRadius: 99, overflow: "hidden" }}>
              <div style={{ height: "100%", background: "#1D9E75", borderRadius: 99, width: `${progressPct}%`, transition: "width .4s ease" }} />
            </div>
            <div style={{ fontSize: 12, color: "var(--color-text-secondary)", marginTop: 8 }}>{progressPct}%</div>
          </div>
        </div>
      )}

      {/* RESULTS STEP */}
      {step === "results" && (
        <div>
          {/* Dashboard */}
          {reportNote && (
            <div style={{ marginBottom: 14, padding: "14px 18px", borderRadius: 16, background: "#eef7ff", border: "1px solid #cfe3ff", color: "#0f4f96", fontSize: 13 }}>
              {reportNote}
            </div>
          )}
          <DashboardPanel parsedJD={parsedJD} candidates={candidates} />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 10, marginBottom: 20 }}>
            {[
              { label: "Total candidates", value: candidates.length },
              { label: "Hire recommended", value: candidates.filter(c => (c.finalScore ?? c.score) >= 7.5).length },
              { label: "Consider", value: candidates.filter(c => { const s = c.finalScore ?? c.score; return s >= 5.5 && s < 7.5; }).length },
              { label: "Avg score", value: (candidates.reduce((sum, c) => sum + (c.finalScore ?? c.score), 0) / candidates.length).toFixed(1) },
            ].map(({ label, value }) => (
              <div key={label} style={{ background: "var(--color-background-secondary)", borderRadius: 8, padding: "10px 14px" }}>
                <div style={{ fontSize: 11, color: "var(--color-text-secondary)" }}>{label}</div>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{value}</div>
              </div>
            ))}
          </div>

          {/* JD parsed summary */}
          {parsedJD && (
            <div style={{ background: "var(--color-background-secondary)", borderRadius: 8, padding: "10px 14px", marginBottom: 16, fontSize: 12 }}>
              <span style={{ fontWeight: 500 }}>Role: </span>{parsedJD.title || "—"} &nbsp;|&nbsp;
              <span style={{ fontWeight: 500 }}>Skills: </span>{(parsedJD.skills || []).slice(0, 6).join(", ")} &nbsp;|&nbsp;
              <span style={{ fontWeight: 500 }}>Exp: </span>{parsedJD.experience || "—"}
            </div>
          )}

          {/* Tabs */}
          <div style={{ display: "flex", gap: 4, marginBottom: 16, borderBottom: "0.5px solid var(--color-border-tertiary)" }}>
            {["ranking", "summary"].map(tab => (
              <button key={tab} onClick={() => setActiveTab(tab)} style={{
                padding: "8px 16px", fontSize: 13, background: "none", border: "none", cursor: "pointer",
                fontWeight: activeTab === tab ? 600 : 400,
                color: activeTab === tab ? "var(--color-text-primary)" : "var(--color-text-secondary)",
                borderBottom: activeTab === tab ? "2px solid #1D9E75" : "2px solid transparent",
                transition: "all .1s",
              }}>{tab === "ranking" ? "🏆 Candidate Ranking" : "📊 Summary Table"}</button>
            ))}
          </div>

          {activeTab === "ranking" && (
            <div>
              {candidates.map((c, i) => (
                <CandidateCard key={c.id} candidate={c} rank={i + 1} onOverride={handleOverride} />
              ))}
            </div>
          )}

          {activeTab === "summary" && (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, tableLayout: "fixed" }}>
                <thead>
                  <tr style={{ background: "var(--color-background-secondary)" }}>
                    {["Rank", "Name", "Score", "Skills", "Exp", "Edu", "Projects", "Comm", "Decision"].map(h => (
                      <th key={h} style={{ padding: "8px 10px", textAlign: "left", fontWeight: 600, fontSize: 12, border: "0.5px solid var(--color-border-tertiary)" }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {candidates.map((c, i) => {
                    const sc = c.finalScore ?? c.score;
                    const col = scoreColor(sc);
                    const rec = recommendation(sc);
                    return (
                      <tr key={c.id} style={{ borderBottom: "0.5px solid var(--color-border-tertiary)" }}>
                        <td style={{ padding: "8px 10px", fontWeight: 600 }}>#{i + 1}</td>
                        <td style={{ padding: "8px 10px", fontWeight: 500 }}>{c.name}</td>
                        <td style={{ padding: "8px 10px", fontWeight: 700, color: col.text }}>{sc.toFixed(1)}</td>
                        {["skills", "experience", "education", "projects", "communication"].map(k => (
                          <td key={k} style={{ padding: "8px 10px" }}>{(c.breakdown[k] || 0).toFixed(1)}</td>
                        ))}
                        <td style={{ padding: "8px 10px" }}>
                          <span style={{ fontSize: 11, padding: "2px 7px", borderRadius: 20, background: col.bg, color: col.text, fontWeight: 500 }}>
                            {rec.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Export */}
          <div style={{ display: "flex", gap: 10, marginTop: 20, paddingTop: 16, borderTop: "0.5px solid var(--color-border-tertiary)" }}>
            <button onClick={exportJSON} style={{ padding: "8px 16px", fontSize: 13, background: "var(--color-background-secondary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 8, cursor: "pointer" }}>
              ↓ Export JSON
            </button>
            <button onClick={exportHTML} style={{ padding: "8px 16px", fontSize: 13, background: "var(--color-background-secondary)", border: "0.5px solid var(--color-border-tertiary)", borderRadius: 8, cursor: "pointer" }}>
              ↓ Export HTML Report
            </button>
            <span style={{ fontSize: 11, color: "var(--color-text-secondary)", alignSelf: "center" }}>
              PDF export: open HTML report in browser → Print → Save as PDF
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
