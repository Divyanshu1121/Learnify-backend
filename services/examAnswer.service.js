"use strict";

const Groq = require("groq-sdk");

let _groq;
const groq = () => {
    if (!_groq) _groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
    return _groq;
};

const GROQ_MODEL = "llama-3.1-8b-instant";
const MAX_WORDS_OVERALL = 1000;


const countWords = (text) => {
    if (!text) return 0;
    return text.trim().split(/\s+/).length;
};

const validateJSONStructure = (parsedJson, marks) => {
    const requiredKeys = ["definition", "points"];
    if (marks >= 4) requiredKeys.push("example");
    if (marks >= 7) requiredKeys.push("explanation", "diagram", "conclusion");

    for (const key of requiredKeys) {
        if (!(key in parsedJson)) {
            throw new Error(`Missing required key: ${key}`);
        }
    }
    if (!Array.isArray(parsedJson.points)) {
        throw new Error("'points' must be an array");
    }
    return true;
};

const validateBulletCount = (parsedJson, marks) => {
    const pointsLength = parsedJson.points.length;
    if (marks === 2 && pointsLength !== 2) throw new Error(`Need exactly 2 points for 2 marks, got ${pointsLength}`);
    if (marks === 3 && pointsLength !== 3) throw new Error(`Need exactly 3 points for 3 marks, got ${pointsLength}`);
    if (marks === 4 && pointsLength !== 4) throw new Error(`Need exactly 4 points for 4 marks, got ${pointsLength}`);
    if (marks === 7 && (pointsLength < 5 || pointsLength > 7)) throw new Error(`Need 5-7 points for 7 marks, got ${pointsLength}`);

    // For non-standard marks, ensure at least some points are generated
    if (![2, 3, 4, 7].includes(marks) && pointsLength < 2) {
        throw new Error(`Insufficient points for ${marks} marks, got ${pointsLength}`);
    }
    return true;
};

const enforceWordLimit = (parsedJson, marks) => {
    let maxLimit = 1500;
    if (marks === 2) maxLimit = 100;
    else if (marks === 3) maxLimit = 150;
    else if (marks === 4) maxLimit = 250;
    else if (marks === 7) maxLimit = 450;

    const buffer = 5;
    const maxAllowed = maxLimit + buffer;

    const getFullText = () => [
        parsedJson.definition,
        parsedJson.explanation,
        ...(Array.isArray(parsedJson.points) ? parsedJson.points : []),
        parsedJson.example,
        parsedJson.diagram,
        parsedJson.conclusion
    ].filter(Boolean).join(" ");

    let currentCount = countWords(getFullText());

    if (currentCount > maxAllowed) {
        if (parsedJson.explanation && typeof parsedJson.explanation === 'string') {
            const words = parsedJson.explanation.trim().split(/\s+/);
            const overage = currentCount - maxAllowed;
            if (words.length > overage) {
                parsedJson.explanation = words.slice(0, words.length - overage).join(" ") + "...";
                currentCount = countWords(getFullText());
            } else {
                parsedJson.explanation = "";
                currentCount = countWords(getFullText());
            }
        }

        if (currentCount > maxAllowed && parsedJson.example && typeof parsedJson.example === 'string') {
            const words = parsedJson.example.trim().split(/\s+/);
            const overage = currentCount - maxAllowed;
            if (words.length > overage) {
                parsedJson.example = words.slice(0, words.length - overage).join(" ") + "...";
                currentCount = countWords(getFullText());
            } else {
                parsedJson.example = "";
                currentCount = countWords(getFullText());
            }
        }
    }
};

const updateWordCountField = (parsedJson) => {
    const currentCount = countWords([
        parsedJson.definition,
        parsedJson.explanation,
        ...(Array.isArray(parsedJson.points) ? parsedJson.points : []),
        parsedJson.example,
        parsedJson.diagram,
        parsedJson.conclusion
    ].filter(Boolean).join(" "));
    parsedJson.wordCount = currentCount;
    return currentCount;
};

/**
 * Validate word count against per-mark ranges with tiered behaviour.
 *
 * For ALL mark types:
 *   < hardFail       → HARD FAIL (throw) — triggers 1 regeneration
 *   hardFail–softMin → WARN + accept (no regen)
 *   softMin–max      → ACCEPT (ideal range)
 *   > max            → WARN + accept (enforceWordLimit already trimmed)
 *
 * Thresholds per mark:
 *   2m  → hardFail: 20,  softMin: 40,  ideal: 60–100
 *   3m  → hardFail: 30,  softMin: 70,  ideal: 120–150
 *   4m  → hardFail: 60,  softMin: 120, ideal: 180–250
 *   7m  → hardFail: 200, softMin: 260, ideal: 300–450
 *
 * Returns a status string: 'ok' | 'warn'
 */
const validateWordRange = (wordCount, marks) => {
    const ranges = {
        2: { hardFail: 20, softMin: 40, idealMin: 60, max: 100 },
        3: { hardFail: 30, softMin: 70, idealMin: 120, max: 150 },
        4: { hardFail: 60, softMin: 120, idealMin: 180, max: 250 },
        7: { hardFail: 200, softMin: 260, idealMin: 300, max: 450 },
    };

    const range = ranges[marks];

    // Unknown mark value — skip validation
    if (!range) return 'ok';

    const { hardFail, softMin, idealMin, max } = range;

    if (wordCount < hardFail) {
        throw new Error(
            `Word count ${wordCount} is critically low (< ${hardFail}) for ${marks} marks. Regenerating.`
        );
    }

    if (wordCount < softMin) {
        console.warn(
            `[WordRange] ${marks}-mark answer has ${wordCount} words — below soft minimum (${softMin}). Accepting with warning.`
        );
        return 'warn';
    }

    if (wordCount < idealMin) {
        console.warn(
            `[WordRange] ${marks}-mark answer has ${wordCount} words — in soft-accept zone (${softMin}–${idealMin}). Accepted.`
        );
        return 'warn';
    }

    if (wordCount > max) {
        console.warn(
            `[WordRange] ${marks}-mark answer has ${wordCount} words after trimming (> ${max}). Accepting trimmed result.`
        );
        return 'warn';
    }

    return 'ok';
};

const regenerateWithStrictMode = async (generateFn, maxRetries = 1) => {
    let lastError = null;
    let attempt = 0;
    const startTime = Date.now();

    while (attempt <= maxRetries) {
        try {
            const feedback = attempt > 0
                ? `\n\nPrevious output violated formatting rules. Strictly follow JSON and word limits. Specific failure: ${lastError.message}`
                : "";

            const attemptStart = Date.now();
            const result = await generateFn(feedback);
            const attemptEnd = Date.now();

            if (attempt > 0) {
                console.log(`[Validation Retry] Attempt ${attempt} succeeded in ${attemptEnd - attemptStart}ms`);
            }
            return result;
        } catch (error) {
            lastError = error;
            attempt++;
            const attemptEnd = Date.now();
            console.warn(`[Validation Failed] Attempt ${attempt} failed in ${attemptEnd - startTime}ms. Reason: ${error.message}`);
        }
    }

    console.error(`[ExamService] FAILED after ${maxRetries} retries. Total time: ${Date.now() - startTime}ms. Last error: ${lastError.message}`);
    throw new Error(`Failed to generate valid formatting after ${maxRetries} retries. Last error: ${lastError.message}`);
};

const DIAGRAM_TOPIC_KEYWORDS = [
    // Networking
    "network", "networking", "lan", "wan", "wlan", "topology",
    "router", "switch", "hub", "firewall", "osi", "tcp", "udp", "ip",
    "dns", "dhcp", "http", "socket", "subnet", "vlan", "nat", "vpn",
    // System / OS
    "operating system", "os", "process", "thread", "memory", "paging", "segmentation",
    "scheduling", "deadlock", "semaphore", "mutex", "file system", "inode",
    "virtual memory", "cache", "pipeline", "cpu", "interrupt",
    // Architecture / Hardware
    "architecture", "cpu architecture", "risc", "cisc", "bus", "register",
    "alu", "control unit", "fetch", "decode", "execute",
    // Databases
    "database", "er diagram", "entity relationship", "schema", "normalization",
    "b-tree", "index", "sql", "relational", "table", "join",
    // Data Structures / Algorithms
    "tree", "binary tree", "bst", "avl", "heap", "graph", "linked list",
    "stack", "queue", "hash table", "sorting", "searching",
    // Distributed / Cloud
    "distributed", "cloud", "load balancer", "microservice", "api gateway",
    "client server", "peer to peer", "p2p",
    // SDLC / Design
    "sdlc", "waterfall", "agile", "uml", "class diagram", "sequence diagram",
    "software architecture", "mvc", "mvvm", "design pattern",
];

const isDiagramTopic = (topic, question = "") => {
    const haystack = `${topic} ${question}`.toLowerCase();
    return DIAGRAM_TOPIC_KEYWORDS.some((kw) => haystack.includes(kw));
};

const generateDiagram = async (topic, question) => {
    const systemPrompt = `You are an exam diagram specialist for Indian university (GTU) students.
Generate a simple ASCII diagram that illustrates the key concept asked in the question.

STRICT RULES:
1. Output ONLY a raw JSON object: {"diagram": "...your diagram..."}
2. Diagram must use plain ASCII characters: letters, numbers, -, |, +, >, <, [, ], (, ), /, \\, =, ~, )
3. NO Unicode, NO box-drawing characters (no ─ ┐ └ etc.)
4. Maximum 8 lines. If shorter, that is fine.
5. Every line must be ≤ 70 characters.
6. Must be drawable by hand in an exam hall.
7. Do NOT include any explanation text — the diagram only.
8. Common notations to use:
   - Arrows:  -->   <--   ---    ===
   - Nodes:   [Label]   (Label)   <Label>
   - Wireless: Device )) [AP]
   - Layers:  +----------+
              |  Layer   |
              +----------+
9. If you cannot produce a meaningful diagram for this topic, return: {"diagram": ""}`;

    const userMessage = `Topic: ${topic}\nQuestion: ${question.slice(0, 300)}`;

    try {
        const response = await groq().chat.completions.create({
            model: GROQ_MODEL,
            messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: userMessage }
            ],
            temperature: 0.2,
            max_tokens: 300,
            response_format: { type: "json_object" }
        });

        let raw = response.choices[0]?.message?.content?.trim() || "{}";
        if (raw.startsWith("```json")) {
            raw = raw.replace(/^```json\s*/, "").replace(/\s*```$/, "");
        }

        const parsed = JSON.parse(raw);
        const diagram = (parsed.diagram || "").trim();

        const lines = diagram.split("\n");
        if (lines.length > 10) return "";
        const hasBadChars = lines.some((l) => /[\u2500-\u257F]/.test(l));
        if (hasBadChars) return "";

        return diagram;
    } catch (err) {
        console.warn("[generateDiagram] Error:", err.message);
        return "";
    }
};

const examTemplateBuilder = (question, marks, topic) => {
    const wordGuidance = {
        2: `TARGET: 60–100 words total across all fields.
- "definition": One full sentence (15–25 words).
- "points": Exactly 2 bullet points, each 20–35 words. Write complete, detailed sentences — NOT fragments.`,
        3: `TARGET: 120–150 words total across all fields.
- "definition": One full sentence (15–25 words).
- "points": Exactly 3 bullet points, each 30–45 words. Write complete, detailed sentences — NOT fragments.`,
        4: `TARGET: 180–250 words total across all fields.
- "definition": One full sentence (15–25 words).
- "points": Exactly 4 bullet points, each 30–45 words. Write complete sentences.
- "example": A real-world example in 40–60 words.`,
        7: `TARGET: 350–450 words total across all fields.
- "definition": 2–3 sentences (30–50 words).
- "explanation": 3–5 sentences expanding on the concept (60–100 words).
- "points": 5–7 bullet points, each 25–40 words.
- "example": A detailed real-world example (50–80 words).
- "conclusion": 2–3 closing sentences (30–50 words).`
    };

    const systemPrompt = `You are an academic university exam answer generator for Indian university (GTU) students.

You MUST generate strictly structured JSON answers according to allocated marks.

CRITICAL WORD COUNT REQUIREMENT FOR ${marks} MARKS:
${wordGuidance[marks] || 'Write a thorough, detailed answer.'}

IMPORTANT: Each bullet point and field MUST be written as complete, detailed sentences with enough depth to reach the word target. Do NOT write one-word or fragment answers. Expand every point with explanation.

GENERAL RULES:
- Formal academic tone.
- No conversational language.
- No markdown inside JSON strings.
- No decorative headings.
- No AI disclaimers.
- No repetition.

STRUCTURE FOR ${marks} MARKS:
${marks === 2 ? `{
  "definition": "One clear sentence defining the concept (15–25 words)",
  "points": ["First detailed point with full explanation (20–35 words)", "Second detailed point with full explanation (20–35 words)"],
  "wordCount": <total word count as integer>
}` :
            marks === 3 ? `{
  "definition": "One clear sentence defining the concept (15–25 words)",
  "points": ["First detailed point (30–45 words)", "Second detailed point (30–45 words)", "Third detailed point (30–45 words)"],
  "wordCount": <total word count as integer>
}` :
                marks === 4 ? `{
  "definition": "One clear definition sentence (15–25 words)",
  "points": ["First detailed point (30–45 words)", "Second detailed point (30–45 words)", "Third detailed point (30–45 words)", "Fourth detailed point (30–45 words)"],
  "example": "A concrete real-world example explaining the concept (40–60 words)",
  "wordCount": <total word count as integer>
}` :
                    `{
  "definition": "2–3 sentences defining and introducing the concept (30–50 words)",
  "explanation": "3–5 sentences expanding the concept with details (60–100 words)",
  "points": ["Point 1 (25–40 words)", "Point 2 (25–40 words)", "Point 3 (25–40 words)", "Point 4 (25–40 words)", "Point 5 (25–40 words)"],
  "example": "Detailed real-world example (50–80 words)",
  "diagram": "",
  "conclusion": "2–3 concluding sentences (30–50 words)",
  "wordCount": <total word count as integer>
}`
        }

Respond ONLY in valid JSON. No extra text outside JSON.`;

    const userMessage = `Question: ${question}\nMarks: ${marks}\nTopic: ${topic || 'General'}`;

    // Token limits: ~1 token ≈ 0.75 words. Add 40% buffer for JSON structure overhead.
    let expectedTokens = 1200;
    if (marks === 2) expectedTokens = 350;
    else if (marks === 3) expectedTokens = 550;
    else if (marks === 4) expectedTokens = 750;

    return { systemPrompt, userMessage, maxTokens: expectedTokens };
};

const normalTemplateBuilder = (question, topic) => {
    const systemPrompt = `You are a helpful, expert AI tutor. 
Your goal is to explain concepts clearly, patiently, and in an engaging manner.

CRITICAL RULES:
- Explain the concept thoroughly.
- You may use conversational, encouraging language.
- Use analogies or simple examples if it helps comprehension.
- Format beautifully using Markdown (bolding, lists, code blocks if needed).
- No strict word limits, prioritize deep understanding.`;

    const userMessage = `Topic: ${topic || 'General'}\nCan you explain this clearly to me: ${question}`;

    return { systemPrompt, userMessage, maxTokens: 1500 };
};

const generateExamAnswer = async ({ question, marks, topic, isExamMode = true }) => {
    if (!question || typeof question !== "string") {
        throw new Error("Question is required.");
    }
    const safeQuestion = question.trim().slice(0, 500);
    const safeTopic = (topic || "General").trim().slice(0, 100);

    const numericMarks = parseInt(marks, 10);
    if (isExamMode && (isNaN(numericMarks) || numericMarks < 1 || numericMarks > 15)) {
        throw new Error("Marks must be a valid number between 1 and 15 for exam mode.");
    }

    const generateCall = async (feedback = "") => {
        const { systemPrompt, userMessage, maxTokens } = isExamMode
            ? examTemplateBuilder(safeQuestion, numericMarks, safeTopic)
            : normalTemplateBuilder(safeQuestion, safeTopic);

        const finalSystemPrompt = systemPrompt + feedback;

        const response = await groq().chat.completions.create({
            model: GROQ_MODEL,
            messages: [
                { role: "system", content: finalSystemPrompt },
                { role: "user", content: userMessage }
            ],
            temperature: isExamMode ? 0.3 : 0.7,
            max_tokens: maxTokens,
            ...(isExamMode && { response_format: { type: "json_object" } })
        });

        let answerText = response.choices[0]?.message?.content?.trim() || "";

        if (!answerText) {
            throw new Error("Failed to generate answer from AI.");
        }

        let wordLength = 0;
        let formatValidated = true;
        let structuredAnswerResult = answerText;

        if (isExamMode) {
            if (answerText.startsWith('```json')) {
                answerText = answerText.replace(/^```json\s*/, '').replace(/\s*```$/, '');
            }

            let parsedJson;
            try {
                parsedJson = JSON.parse(answerText);
            } catch (e) {
                throw new Error("Invalid JSON format.");
            }

            validateJSONStructure(parsedJson, numericMarks);
            validateBulletCount(parsedJson, numericMarks);

            enforceWordLimit(parsedJson, numericMarks);
            wordLength = updateWordCountField(parsedJson);

            validateWordRange(wordLength, numericMarks);

            structuredAnswerResult = parsedJson;

            if (numericMarks >= 7 && isDiagramTopic(safeTopic, safeQuestion)) {
                const existingDiagram = (parsedJson.diagram || "").trim();
                if (existingDiagram.length < 20) {
                    const freshDiagram = await generateDiagram(safeTopic, safeQuestion);
                    if (freshDiagram) {
                        structuredAnswerResult = { ...parsedJson, diagram: freshDiagram };
                    }
                }
            }
        } else {
            wordLength = countWords(answerText);
            if (wordLength > MAX_WORDS_OVERALL) {
                const words = answerText.split(/\s+/).slice(0, MAX_WORDS_OVERALL);
                structuredAnswerResult = words.join(" ") + "... [Trimmed for length limit]";
                wordLength = countWords(structuredAnswerResult);
                formatValidated = false;
            }
        }

        return {
            structuredAnswer: structuredAnswerResult,
            wordCount: wordLength,
            formatValidated,
            mode: isExamMode ? "exam" : "tutor"
        };
    };

    return await regenerateWithStrictMode(generateCall, isExamMode ? 1 : 0);
};

const generateFlashcardsFromAnswer = async (answerText, topic) => {
    const systemPrompt = `You are an expert tutor creating memory-worthy flashcards for students.
Your task is to extract exactly 2 to 3 core concepts from the provided text and turn them into short Q&A flashcards.

CRITICAL RULES:
1. Return strictly JSON with the following structure:
{
  "flashcards": [
    {
      "front": "Short question capturing the concept",
      "back": "Clear, concise answer (max 2 sentences)"
    }
  ]
}
2. Extract the most important takeaways.
3. Output ONLY valid JSON, do not wrap in markdown quotes.`;

    const userMessage = `Topic: ${topic}
Answer Text:
${answerText.slice(0, 3000)}`;

    const response = await groq().chat.completions.create({
        model: GROQ_MODEL,
        messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userMessage }
        ],
        temperature: 0.3,
        max_tokens: 500,
        response_format: { type: "json_object" }
    });

    let resultText = response.choices[0]?.message?.content?.trim() || "{}";
    if (resultText.startsWith('```json')) {
        resultText = resultText.replace(/^```json\s*/, '').replace(/\s*```$/, '');
    }

    try {
        const parsed = JSON.parse(resultText);
        return parsed.flashcards || [];
    } catch (e) {
        console.error("Failed to parse flashcards JSON:", e, resultText);
        return [];
    }
};


const generateTwoMarkSummary = async (answerText) => {
    const systemPrompt = `You are a strict academic summarizer.
Your task is to compress the provided text into a 2-Mark Summary.

CRITICAL RULES:
1. Return strictly JSON with exactly ONE field: "summary".
   Example: {"summary": "- Point 1\\n- Point 2"}
2. Summary MUST be strictly 2-3 bullet points.
3. Maximum 80-100 words total.
4. No conversational filler, no missing concepts. Keep it direct and academic.
5. Output ONLY valid JSON.`;

    const userMessage = `Compress this answer into a 2-mark summary:\n\n${answerText.slice(0, 3000)}`;

    const response = await groq().chat.completions.create({
        model: GROQ_MODEL,
        messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userMessage }
        ],
        temperature: 0.2,
        max_tokens: 200,
        response_format: { type: "json_object" }
    });

    let resultText = response.choices[0]?.message?.content?.trim() || "{}";
    if (resultText.startsWith('```json')) {
        resultText = resultText.replace(/^```json\s*/, '').replace(/\s*```$/, '');
    }

    try {
        const parsed = JSON.parse(resultText);
        return parsed.summary || resultText;
    } catch (e) {
        console.error("Failed to parse summary JSON:", e, resultText);
        return resultText;
    }
};

const evaluateStudentAnswer = async (studentAnswer, modelAnswerText, marks) => {
    const systemPrompt = `You are a strict but fair university exam evaluator.
Your task is to compare the student's answer against the model answer and evaluate it.

CRITICAL RULES:
1. Return strictly JSON with the following structure:
{
  "coveragePercentage": 85,
  "missingPoints": ["Point A that was missed", "Point B that was missed"],
  "structureScore": 8,
  "wordLimitCheck": "Status of word limit (e.g. 'Good', 'Too short', 'Too verbose')",
  "estimatedMarks": 3,
  "feedback": "Overall constructive feedback."
}
2. Be precise. If the student covered the core concepts, give them credit even if the wording is different.
3. Compare the content fairly based on the total marks (${marks}).
4. Output ONLY valid JSON.`;

    const userMessage = `Model Answer (for ${marks} marks):\n${modelAnswerText.slice(0, 3000)}\n\nStudent Answer:\n${studentAnswer.slice(0, 3000)}`;

    const response = await groq().chat.completions.create({
        model: GROQ_MODEL,
        messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userMessage }
        ],
        temperature: 0.2,
        max_tokens: 500,
        response_format: { type: "json_object" }
    });

    let resultText = response.choices[0]?.message?.content?.trim() || "{}";
    if (resultText.startsWith('```json')) {
        resultText = resultText.replace(/^```json\s*/, '').replace(/\s*```$/, '');
    }

    try {
        const parsed = JSON.parse(resultText);
        return parsed;
    } catch (e) {
        console.error("Failed to parse evaluation JSON:", e, resultText);
        throw new Error("Failed to evaluate answer properly.");
    }
};

module.exports = {
    generateExamAnswer,
    generateFlashcardsFromAnswer,
    generateTwoMarkSummary,
    evaluateStudentAnswer
};
