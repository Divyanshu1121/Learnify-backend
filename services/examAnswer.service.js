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
    let structureRules = "";
    let expectedTokens = 500;
    let totalMaxWords = marks * 40;

    if (marks === 2) {
        structureRules = `
[STRICT CAP: Maximum 50-70 words TOTAL across all fields]
- Definition: 1 short bulleted sentence (max 15 words, start with '- ')
- Explanation: Leave empty ("")
- Points: Exactly 2 short bullet points (max 10 words each)
- Example: 1 short bulleted sentence (max 15 words) or empty
- Diagram: Leave empty ("")
- Conclusion: Leave empty ("")`;
        expectedTokens = 150;
    } else if (marks === 3) {
        structureRules = `
[STRICT CAP: Maximum 90-110 words TOTAL across all fields]
- Definition: 1 concise bulleted sentence (max 20 words, start with '- ')
- Explanation: Leave empty ("")
- Points: Exactly 3 bullet points (max 15 words each)
- Example: 1 short bulleted sentence (max 20 words)
- Diagram: Leave empty ("")
- Conclusion: Leave empty ("")`;
        expectedTokens = 250;
    } else if (marks === 4) {
        structureRules = `
[STRICT CAP: Maximum 130-160 words TOTAL across all fields]
- Definition: 1-2 bulleted sentences (max 30 words, start with '- ')
- Explanation: 2-3 short bullet points (max 40 words total)
- Points: Exactly 4 crisp bullet points (max 15 words each)
- Example: 1 short bulleted example (max 20 words)
- Diagram: ASCII diagram if highly relevant, else empty
- Conclusion: 1 short bulleted sentence (max 15 words)`;
        expectedTokens = 400;
    } else if (marks === 7) {
        totalMaxWords = 300;
        structureRules = `
[STRICT CAP: Maximum 250-300 words TOTAL across all fields]
- Definition: Clear bulleted definition (max 40 words, start with '- ')
- Explanation: 3-4 bullet points detailing core concept (max 80 words total)
- Points: 5-6 detailed bullet points (max 20 words each)
- Example: Concrete technical bulleted example (max 40 words)
- Diagram: ASCII diagram (if technical) or empty
- Conclusion: Bulleted Summary/Advantages (max 30 words)`;
        expectedTokens = 800;
    } else {
        const expectedPoints = Math.max(2, Math.min(marks, 8));
        totalMaxWords = marks * 40;
        structureRules = `
[STRICT CAP: Maximum ${totalMaxWords} words TOTAL across all fields]
- Proportionally scale content for exactly ${marks} marks.
- Do NOT exceed ${totalMaxWords} words total.
- Generate exactly ${expectedPoints} bullet points.`;
        expectedTokens = marks * 100;
    }

    const systemPrompt = `You are a strict academic exam evaluator writing a model answer for an Indian university (GTU style).
Your task is to generate ONLY the exact exam answer in strict JSON format.

CRITICAL EXAM RULES:
1. MUST Output valid JSON only, using this exact schema:
{
  "definition": "Clear, concise bulleted definition (start with '- ')",
  "explanation": "Detailed explanation using strict bullet points (start lines with '- ') if applicable, otherwise empty string \\"\\"",
  "points": ["Point 1", "Point 2", "Point 3"],
  "example": "Real world bulleted example (start with '- ') or empty string \\"\\"",
  "diagram": "ASCII diagram or textual description, or empty string \\"\\"",
  "conclusion": "Brief bulleted conclusion/advantages (start with '- ') or empty string \\"\\""
}
2. ABSOLUTE WORD COUNT LIMIT: You are being tested on extreme brevity. If your TOTAL word count across all JSON fields exceeds ${totalMaxWords} words, YOU FAIL.
3. USE BULLET POINTS EVERYWHERE: Do not write paragraphs or blocks of text. Structure your explanation, definition, example, and conclusion entirely as bullet points starting with '- '.
4. NO CONVERSATIONAL FILLER. Never use words like "Here is", "Sure", "In conclusion".
5. ABSOLUTELY NO BLOG-STYLE WRITING. Keep sentences sharp and clinical.
6. IF A FIELD SAYS "Leave empty", YOU MUST OUTPUT "".
7. Strictly adhere to the following field-level constraints based on the ${marks}-mark weight:
${structureRules}

Output ONLY the JSON object. Do not wrap it in markdown block quotes.`;


    const userMessage = `Topic: ${topic}\nQuestion: ${question}\nMarks: ${marks}`;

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

    const { systemPrompt, userMessage, maxTokens } = isExamMode
        ? examTemplateBuilder(safeQuestion, numericMarks, safeTopic)
        : normalTemplateBuilder(safeQuestion, safeTopic);

    const response = await groq().chat.completions.create({
        model: GROQ_MODEL,
        messages: [
            { role: "system", content: systemPrompt },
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
        try {
            if (answerText.startsWith('```json')) {
                answerText = answerText.replace(/^```json\s*/, '').replace(/\s*```$/, '');
            }

            const parsedJson = JSON.parse(answerText);

            const allText = [
                parsedJson.definition,
                parsedJson.explanation,
                ...(Array.isArray(parsedJson.points) ? parsedJson.points : []),
                parsedJson.example,
                parsedJson.diagram,
                parsedJson.conclusion
            ].filter(Boolean).join(" ");

            wordLength = countWords(allText);

            const limit = numericMarks * 80;
            if (wordLength > limit) {
                formatValidated = false;
            }

            structuredAnswerResult = parsedJson;

            if (
                isExamMode &&
                numericMarks >= 7 &&
                isDiagramTopic(safeTopic, safeQuestion)
            ) {
                const existingDiagram = (parsedJson.diagram || "").trim();
                if (existingDiagram.length < 20) {
                    const freshDiagram = await generateDiagram(safeTopic, safeQuestion);
                    if (freshDiagram) {
                        structuredAnswerResult = { ...parsedJson, diagram: freshDiagram };
                    }
                }
            }
        } catch (e) {
            console.error("Failed to parse JSON response:", e, answerText);
            throw new Error("AI returned malformed structured data. Please regenerate.");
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
