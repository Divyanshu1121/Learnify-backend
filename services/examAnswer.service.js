"use strict";

const Groq = require("groq-sdk");

// Use a singleton for the Groq instance so we don't recreate it on every call.
let _groq;
const groq = () => {
    if (!_groq) _groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
    return _groq;
};

const GROQ_MODEL = "llama-3.1-8b-instant";
const MAX_WORDS_OVERALL = 1000;

/**
 * Helper to count words in a string.
 */
const countWords = (text) => {
    if (!text) return 0;
    return text.trim().split(/\s+/).length;
};

/**
 * Builds the strict academic prompt for Exam Mode (examMode = true)
 */
const examTemplateBuilder = (question, marks, topic) => {
    let structureRules = "";
    let expectedTokens = 500;

    if (marks === 2) {
        structureRules = `
- 2–3 concise bullet points
- Definition + 2 key lines
- Max 80–100 words
- No long explanation
- Direct to-the-point`;
        expectedTokens = 200;
    } else if (marks === 3) {
        structureRules = `
- Short definition
- 3 structured bullet points
- Clear, exam-ready language
- 120–150 words
- No unnecessary examples`;
        expectedTokens = 300;
    } else if (marks === 4) {
        structureRules = `
- Definition
- 4 well-explained points
- Optional small example
- 180–250 words
- Clear headings or numbered format`;
        expectedTokens = 500;
    } else if (marks === 7) {
        structureRules = `
- Definition
- Detailed explanation
- 5–7 structured points
- Real-world example
- Diagram (ASCII or described clearly)
- Advantages / conclusion section
- 350–500 words
- Proper academic formatting`;
        expectedTokens = 1000;
    } else {
        // Custom marks logic
        const expectedPoints = Math.max(1, marks);
        const expectedWords = marks * 60;
        structureRules = `
- Proportionally scaled structure for ${marks} marks
- Approximately ${expectedPoints} well-explained points
- Target word count: ~${expectedWords} words
- Maintain formal academic format`;
        expectedTokens = marks * 100;
    }

    const systemPrompt = `You are a strict academic exam evaluator writing a model answer for an Indian university (GTU style).
Your task is to generate ONLY the exact exam answer in strict JSON format.

CRITICAL EXAM RULES:
1. MUST Output valid JSON only, using this exact schema:
{
  "definition": "Clear, concise definition",
  "explanation": "Detailed explanation if applicable, otherwise empty string",
  "points": ["Point 1", "Point 2", "Point 3"],
  "example": "Real world example or empty string",
  "diagram": "ASCII diagram or textual description, or empty string",
  "conclusion": "Brief conclusion/advantages or empty string"
}
2. NO CONVERSATIONAL FILLER. Never use words like "Here is", "Sure", "In conclusion".
3. ABSOLUTELY NO BLOG-STYLE WRITING. Keep sentences sharp and clinical.
4. Keep the answer highly structured and direct.
5. Strictly adhere to the following structure based on the mark weight:
${structureRules}

Output ONLY the JSON object. Do not wrap it in markdown block quotes like \`\`\`json.`;


    const userMessage = `Topic: ${topic}\nQuestion: ${question}\nMarks: ${marks}`;

    return { systemPrompt, userMessage, maxTokens: expectedTokens };
};

/**
 * Builds the flexible prompt for Normal Mode (examMode = false)
 */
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

/**
 * Core engine logic to generate and validate the answer.
 */
const generateExamAnswer = async ({ question, marks, topic, isExamMode = true }) => {
    // 1. Validate inputs
    if (!question || typeof question !== "string") {
        throw new Error("Question is required.");
    }
    // Prevent massive prompt injections
    const safeQuestion = question.trim().slice(0, 500);
    const safeTopic = (topic || "General").trim().slice(0, 100);

    const numericMarks = parseInt(marks, 10);
    if (isExamMode && (isNaN(numericMarks) || numericMarks < 1 || numericMarks > 15)) {
        throw new Error("Marks must be a valid number between 1 and 15 for exam mode.");
    }

    // 2. Build prompt based on mode
    const { systemPrompt, userMessage, maxTokens } = isExamMode
        ? examTemplateBuilder(safeQuestion, numericMarks, safeTopic)
        : normalTemplateBuilder(safeQuestion, safeTopic);

    // 3. Call Groq LLM
    const response = await groq().chat.completions.create({
        model: GROQ_MODEL,
        messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userMessage }
        ],
        temperature: isExamMode ? 0.3 : 0.7, // Lower temp for strict exams, higher for creative tutoring
        max_tokens: maxTokens,
        ...(isExamMode && { response_format: { type: "json_object" } })
    });

    let answerText = response.choices[0]?.message?.content?.trim() || "";

    // 4. Validation Layer
    if (!answerText) {
        throw new Error("Failed to generate answer from AI.");
    }

    let wordLength = 0;
    let formatValidated = true;
    let structuredAnswerResult = answerText;

    if (isExamMode) {
        try {
            // Groq may wrap in markdown block despite instructions
            if (answerText.startsWith('```json')) {
                answerText = answerText.replace(/^```json\s*/, '').replace(/\s*```$/, '');
            }

            const parsedJson = JSON.parse(answerText);

            // Extract all text to count words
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
                formatValidated = false; // Flag that it was verbose
            }

            structuredAnswerResult = parsedJson;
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

module.exports = {
    generateExamAnswer,
};
