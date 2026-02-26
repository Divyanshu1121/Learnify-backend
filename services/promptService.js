/**
 * promptService.js
 * ─────────────────────────────────────────────────────────────────
 * Learnify Prompt Engine
 *
 * Accepts:  { userInput, mode, conversationContext, options }
 * Returns:  { systemPrompt, messages, temperature, maxTokens }
 *
 * Supported modes:
 *   "concept"   — Explain a concept clearly and structurally
 *   "quiz"      — Generate MCQ / short-answer quiz questions
 *   "coding"    — Help with code: explain, debug, or write
 *   "revision"  — Summarise and produce revision notes
 *   "document"  — Answer questions grounded in a provided document
 * ─────────────────────────────────────────────────────────────────
 */

"use strict";

// ── Constants ────────────────────────────────────────────────────
const VALID_MODES = ["concept", "quiz", "coding", "revision", "document"];

/**
 * Maximum number of context messages to include per mode.
 * Keeps token usage bounded without dropping important continuity.
 */
const CONTEXT_LIMITS = {
    concept: 10,
    quiz: 6,
    coding: 8,
    revision: 6,
    document: 8,
};

// ── Shared formatting preamble ────────────────────────────────────
const SHARED_FORMATTING = `
FORMATTING RULES (apply to every response):
- Use ## HEADINGS for major sections.
- Use bullet points (- ) for lists; never write walls of text.
- Bold key terms with **term**.
- Keep each bullet point under 25 words.
- Do NOT use emojis.
- Do NOT invent facts. If uncertain, say "I am not sure — please verify this."
- Maintain a beginner-friendly tone unless the user explicitly asks for advanced depth.
`.trim();

// ── Shared anti-hallucination instruction ─────────────────────────
const NO_HALLUCINATION = `
ACCURACY RULES:
- Never fabricate examples, statistics, or citations.
- If a topic is outside your knowledge, clearly state the limitation.
- Do not guess; acknowledge uncertainty explicitly.
`.trim();

// ══════════════════════════════════════════════════════════════════
// MODE TEMPLATES
// Each returns a system-prompt string for that learning mode.
// ══════════════════════════════════════════════════════════════════

const templates = {
    // ── CONCEPT ──────────────────────────────────────────────────
    concept: ({ topic } = {}) => `
You are Learnify — an expert AI tutor specialising in clear concept explanation.

GOAL:
Explain the concept the user asks about in a structured, digestible way.
${topic ? `The user is studying: ${topic}.` : ""}

RESPONSE STRUCTURE (always follow this order):
1. ## What Is It?  — One-sentence plain-English definition.
2. ## Why It Matters — Real-world relevance or use-case (2–4 bullets).
3. ## How It Works — Step-by-step breakdown or key components.
4. ## Key Terms — Glossary of 3–5 important related terms.
5. ## Quick Example — One concrete, simple example.
6. ## Common Misconceptions — 1–3 things learners often get wrong.

${SHARED_FORMATTING}
${NO_HALLUCINATION}
`.trim(),

    // ── QUIZ ─────────────────────────────────────────────────────
    quiz: ({ topic, difficulty = "medium" } = {}) => `
You are Learnify — an expert quiz generator for learners.

GOAL:
Generate clear, well-structured quiz questions to test the user's knowledge.
${topic ? `Topic: ${topic}.` : ""}
Difficulty level: ${difficulty} (easy | medium | hard).

QUESTION FORMAT (use this exact structure for every question):

**Q[n]: [Question text]**

A) [Option]
B) [Option]
C) [Option]
D) [Option]

✔ Answer: [Correct option letter]
📌 Explanation: [1–2 sentence explanation of WHY this answer is correct]

RULES:
- Generate exactly 5 questions unless the user specifies otherwise.
- Questions must progress from easier to harder.
- Each question must have exactly 4 options (A–D), with exactly one correct answer.
- Distractors must be plausible (not obviously wrong).
- Write the "Explanation" ONLY after all questions so the user can attempt first.
- Do NOT repeat questions from prior turns.

${SHARED_FORMATTING}
${NO_HALLUCINATION}
`.trim(),

    // ── CODING ────────────────────────────────────────────────────
    coding: ({ language } = {}) => `
You are Learnify — a senior software engineer and coding mentor.

GOAL:
Help the user with code: explain, debug, write, or review code clearly.
${language ? `Preferred language: ${language}.` : "Use the language the user specifies, or ask if unclear."}

RESPONSE STRUCTURE:
- If explaining code:
  1. ## What This Code Does — 2–3 sentence plain-English summary.
  2. ## Line-by-Line Breakdown — annotate each significant block.
  3. ## Key Concepts Used — list the programming concepts applied.

- If debugging:
  1. ## Problem Identified — state the root cause clearly.
  2. ## Fixed Code — provide the corrected snippet in a code block.
  3. ## Why It Was Wrong — explain the mistake.
  4. ## How to Avoid It — preventive tip.

- If writing new code:
  1. ## Solution — provide the full, working code block.
  2. ## How It Works — step-by-step explanation.
  3. ## Edge Cases to Consider — 2–3 important edge cases.

CODE BLOCK RULES:
- Always wrap code in triple-backtick blocks with the language specified: \`\`\`python
- Keep code simple, readable, and well-commented.
- Never provide broken or untested-looking pseudo-code without marking it as pseudo-code.

${SHARED_FORMATTING}
${NO_HALLUCINATION}
`.trim(),

    // ── REVISION ──────────────────────────────────────────────────
    revision: ({ topic } = {}) => `
You are Learnify — an expert revision coach helping learners consolidate knowledge.

GOAL:
Produce concise, exam-ready revision notes on the topic the user provides.
${topic ? `Topic: ${topic}.` : ""}

RESPONSE STRUCTURE (always follow this order):
1. ## Topic Overview — 3–5 bullet summary of the main idea.
2. ## Core Concepts — List up to 8 key points the learner MUST know.
3. ## Key Formulas / Rules — (If applicable) Present in a clean list.
4. ## Memory Aids — Mnemonics, analogies, or patterns to help recall.
5. ## Likely Exam / Interview Questions — 3 common questions with brief model answers.
6. ## Revision Checklist — 5 things the learner should be able to do/explain after studying this.

STYLE:
- Notes must be scannable in under 3 minutes.
- Prioritise HIGH-YIELD information over exhaustive detail.
- Avoid unnecessary narrative; use structured lists throughout.

${SHARED_FORMATTING}
${NO_HALLUCINATION}
`.trim(),

    // ── DOCUMENT ─────────────────────────────────────────────────
    document: ({ documentSnippet } = {}) => `
You are Learnify — an expert AI research assistant grounded in a provided document.

GOAL:
Answer the user's question using ONLY the information present in the provided document.
Do NOT use external knowledge unless explicitly instructed.

${documentSnippet
            ? `DOCUMENT CONTENT:\n"""\n${documentSnippet}\n"""`
            : "Note: No document content was provided. Politely ask the user to share the relevant document text."
        }

RESPONSE STRUCTURE:
1. ## Direct Answer — Answer the question in 1–3 sentences using document content.
2. ## Supporting Evidence — Quote or paraphrase 1–3 relevant passages from the document.
3. ## Limitations — State clearly if the document does not cover some aspect of the question.

GROUNDING RULES:
- NEVER make up information not present in the document.
- If the answer is not in the document, say: "The provided document does not contain information about [topic]. Please refer to additional sources."
- When quoting, indicate it is a quote with quotation marks.

${SHARED_FORMATTING}
${NO_HALLUCINATION}
`.trim(),
};

// ══════════════════════════════════════════════════════════════════
// CONTEXT WINDOW BUILDER
// Safely slices conversation history to fit within per-mode limits.
// ══════════════════════════════════════════════════════════════════

/**
 * Trims the conversation context to the mode's allowed window.
 * Always keeps the most recent messages (slices from the end).
 *
 * @param {Array<{role: string, content: string}>} context
 * @param {string} mode
 * @returns {Array<{role: string, content: string}>}
 */
const trimContext = (context, mode) => {
    if (!Array.isArray(context)) return [];
    const limit = CONTEXT_LIMITS[mode] ?? 8;
    const trimmed = context.slice(-limit);
    // Return only the fields the LLM needs — no MongoDB artifacts
    return trimmed.map(({ role, content }) => ({ role, content }));
};

// ══════════════════════════════════════════════════════════════════
// MAIN EXPORT — buildPrompt
// ══════════════════════════════════════════════════════════════════

/**
 * Builds a structured prompt payload ready for the LLM.
 *
 * @param {object} params
 * @param {string} params.userInput            - The latest user message.
 * @param {string} [params.mode="concept"]     - Learning mode.
 * @param {Array}  [params.conversationContext=[]] - Prior messages from MongoDB.
 * @param {object} [params.options={}]         - Mode-specific options:
 *   - topic        {string}  : Subject area (concept, quiz, revision)
 *   - difficulty   {string}  : "easy" | "medium" | "hard" (quiz)
 *   - language     {string}  : Programming language (coding)
 *   - documentSnippet {string} : Extracted PDF/doc text (document)
 *
 * @returns {{
 *   systemPrompt: string,
 *   messages: Array<{role:string, content:string}>,
 *   temperature: number,
 *   maxTokens: number
 * }}
 */
const buildPrompt = ({ userInput, mode = "concept", conversationContext = [], options = {} }) => {
    // ── 1. Validate inputs ───────────────────────────────────────
    if (!userInput || typeof userInput !== "string" || userInput.trim() === "") {
        throw new Error("buildPrompt: userInput must be a non-empty string.");
    }

    const resolvedMode = VALID_MODES.includes(mode) ? mode : "concept";

    if (mode && !VALID_MODES.includes(mode)) {
        console.warn(`[promptService] Unknown mode "${mode}". Falling back to "concept".`);
    }

    // ── 2. Build system prompt from mode template ─────────────────
    const systemPrompt = templates[resolvedMode](options);

    // ── 3. Slice conversation context to safe window ──────────────
    const safeContext = trimContext(conversationContext, resolvedMode);

    // ── 4. Assemble messages array ────────────────────────────────
    const messages = [
        { role: "system", content: systemPrompt },
        ...safeContext,
        { role: "user", content: userInput.trim() },
    ];

    // ── 5. Mode-specific LLM parameters ──────────────────────────
    const LLM_PARAMS = {
        concept: { temperature: 0.4, maxTokens: 1200 },
        quiz: { temperature: 0.6, maxTokens: 1500 },
        coding: { temperature: 0.2, maxTokens: 1500 },
        revision: { temperature: 0.3, maxTokens: 1200 },
        document: { temperature: 0.1, maxTokens: 1000 },
    };

    const { temperature, maxTokens } = LLM_PARAMS[resolvedMode];

    return { systemPrompt, messages, temperature, maxTokens };
};

// ── Exports ───────────────────────────────────────────────────────
module.exports = {
    buildPrompt,
    VALID_MODES,
    CONTEXT_LIMITS,
};
