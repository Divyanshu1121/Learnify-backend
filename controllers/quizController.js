const fs = require("fs");
const path = require("path");
const pdfParse = require("pdf-parse");
const Document = require("../models/Document");
const Quiz = require("../models/Quiz");
const Groq = require("groq-sdk");
const { trackQuizResult } = require("../services/progressService");
const flashSvc = require("../services/flashcardService");

exports.generateQuiz = async (req, res, next) => {
    try {
        const { id } = req.params;

        const document = await Document.findOne({
            _id: id,
            user: req.user._id,
        });

        // Check if quiz already exists for this document and user
        // If regenerate=true, skip this check to force new quiz
        if (req.query.regenerate !== "true") {
            const existingQuiz = await Quiz.findOne({
                user: req.user._id,
                document: id
            });

            if (existingQuiz) {
                return res.json({ success: true, quiz: existingQuiz });
            }
        }

        const { checkLimit, incrementUsage } = require("../services/subscriptionService");
        try {
            checkLimit(req.user, 'quizzes');
        } catch (e) {
            res.status(403);
            throw e;
        }

        if (!document) {
            return res.status(404).json({ message: "Document not found" });
        }

        const buffer = fs.readFileSync(
            path.join(__dirname, "..", document.filepath)
        );
        const pdfData = await pdfParse(buffer);
        const text = pdfData.text.slice(0, 6000);

        const groq = new Groq({
            apiKey: process.env.GROQ_API_KEY,
        });

        const completion = await groq.chat.completions.create({
            model: "llama-3.1-8b-instant",
            messages: [
                {
                    role: "system",
                    content: `
You are a quiz generator.

STRICT RULES:
- Output ONLY valid JSON
- NO text before or after JSON
- NO markdown
- NO explanations

JSON FORMAT:
{
  "questions": [
    {
      "question": "string",
      "options": ["string", "string", "string", "string"],
      "correctAnswer": "string (must match one of the options exactly)"
    }
  ]
}
IMPORTANT: 
- Generate EXACTLY 5 questions.
- Return ONLY the JSON object. 
- Do not add any markdown formatting like \`\`\`json ... \`\`\`.
- Validate that the JSON is syntactically correct before outputting.
          `,
                },
                {
                    role: "user",
                    content: text,
                },
            ],
            temperature: 0.9,
        });

        const raw = completion.choices[0].message.content;

        // Regex to find the first '{' and last '}' to extract JSON
        const firstBrace = raw.indexOf('{');
        const lastBrace = raw.lastIndexOf('}');

        if (firstBrace === -1 || lastBrace === -1) {
            console.error("RAW AI OUTPUT (No JSON found):", raw);
            throw new Error("AI response does not contain valid JSON");
        }

        const jsonString = raw.substring(firstBrace, lastBrace + 1);

        let parsed;
        try {
            parsed = JSON.parse(jsonString);
        } catch (e) {
            console.error("JSON PARSE ERROR:", e.message);
            console.error("RAW JSON STRING:", jsonString);
            // Attempt to clean JSON if common errors (e.g. trailing commas)
            const cleaned = jsonString.replace(/,\s*}/g, '}').replace(/,\s*]/g, ']');
            try {
                parsed = JSON.parse(cleaned);
            } catch (e2) {
                throw new Error("Failed to parse AI response as JSON");
            }
        }

        if (!Array.isArray(parsed.questions)) {
            throw new Error("Invalid quiz format from AI");
        }

        const quiz = await Quiz.create({
            user: req.user._id,
            document: document._id,
            questions: parsed.questions,
        });

        await incrementUsage(req.user, 'quizzes');

        res.json({ success: true, quiz });
    } catch (error) {
        next(error);
    }
};


exports.saveQuizResult = async (req, res, next) => {
    try {
        const {
            quizId,
            score,
            accuracy,
            correctAnswers,
            wrongAnswers,
            totalQuestions,
            weakConcept,
            mistakeItems,   // NEW: [{ question, correctAnswer, explanation? }]
        } = req.body;

        // Populate document so we can derive topic from its title
        const quiz = await Quiz.findById(quizId).populate("document", "title");
        if (!quiz) {
            res.status(404);
            throw new Error("Quiz not found");
        }

        quiz.score = score;
        quiz.accuracy = accuracy;
        await quiz.save();

        const derivedTopic = quiz.document?.title
            ? quiz.document.title.toLowerCase().trim().slice(0, 150)
            : "general";

        // ── Track quiz progress (fire-and-forget) ────────────────
        const total = Number(totalQuestions);
        if (total > 0) {
            const correct = Number(correctAnswers) || 0;
            const wrong = Number(wrongAnswers) || Math.max(0, total - correct);

            trackQuizResult({
                userId: req.user._id,
                topic: derivedTopic,
                correctAnswers: correct,
                wrongAnswers: wrong,
                totalQuestions: total,
                weakConcept: weakConcept || null,
            }).catch((err) =>
                console.error("[quizController] Progress tracking error:", err.message)
            );
        }

        // ── Auto-generate quiz-mistake flashcards (fire-and-forget) ──
        if (Array.isArray(mistakeItems) && mistakeItems.length > 0) {
            const MAX_AUTO = 5; // cap to prevent spam
            Promise.allSettled(
                mistakeItems.slice(0, MAX_AUTO).map((item) =>
                    flashSvc.convertFromQuizMistake({
                        userId: req.user._id,
                        topic: derivedTopic,
                        question: String(item.question || "").slice(0, 500),
                        correctAnswer: String(item.correctAnswer || "").slice(0, 500),
                        explanation: String(item.explanation || "").slice(0, 400),
                        sourceReferenceId: quiz._id,
                    })
                )
            ).catch((err) =>
                console.warn("[quizController] flashcard auto-gen error:", err.message)
            );
        }

        res.json({ success: true });
    } catch (error) {
        next(error);
    }
};

exports.getQuizHistory = async (req, res) => {
    const quizzes = await Quiz.find({
        document: req.params.id,
        user: req.user._id,
    }).sort({ createdAt: -1 });

    res.json(quizzes);
};

// ══════════════════════════════════════════════════════════════════
// POST /api/roadmap/:id/phase/:phaseIndex/quiz
// Generates a 5-question MCQ quiz based on the phase's topics.
// Does NOT require a document — topics come from the roadmap phase.
// ══════════════════════════════════════════════════════════════════
exports.generatePhaseQuiz = async (req, res, next) => {
    try {
        const { id, phaseIndex } = req.params;
        const Roadmap = require("../models/Roadmap");

        const roadmap = await Roadmap.findOne({ _id: id, userId: req.user._id });
        if (!roadmap) {
            res.status(404);
            throw new Error("Roadmap not found.");
        }

        const idx = Number(phaseIndex);
        if (isNaN(idx) || idx < 0 || idx >= roadmap.phases.length) {
            res.status(400);
            throw new Error("Invalid phase index.");
        }

        const phase = roadmap.phases[idx];
        const topicList = phase.topics.join(", ");

        const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

        const completion = await groq.chat.completions.create({
            model: "llama-3.1-8b-instant",
            temperature: 0.7,
            messages: [
                {
                    role: "system",
                    content: `You are a quiz generator. Output ONLY valid JSON — no markdown, no explanation.

JSON FORMAT:
{
  "questions": [
    {
      "question": "string",
      "options": ["string", "string", "string", "string"],
      "correctAnswer": "string (must match one option exactly)"
    }
  ]
}

RULES:
- Generate EXACTLY 5 questions.
- Questions must test understanding of the given topics.
- Options must be 4, plausible, and distinct.
- correctAnswer must exactly match one of the options.
- Output ONLY the JSON object.`,
                },
                {
                    role: "user",
                    content: `Generate 5 quiz questions on these topics: ${topicList}\n\nPhase title: "${phase.title}"`,
                },
            ],
        });

        const raw = completion.choices[0].message.content;
        const firstBrace = raw.indexOf("{");
        const lastBrace = raw.lastIndexOf("}");
        if (firstBrace === -1 || lastBrace === -1) throw new Error("AI did not return valid JSON.");

        let parsed;
        try {
            parsed = JSON.parse(raw.substring(firstBrace, lastBrace + 1));
        } catch {
            const cleaned = raw.substring(firstBrace, lastBrace + 1)
                .replace(/,\s*}/g, "}")
                .replace(/,\s*]/g, "]");
            parsed = JSON.parse(cleaned);
        }

        if (!Array.isArray(parsed.questions) || parsed.questions.length === 0) {
            throw new Error("Invalid quiz format returned.");
        }

        return res.status(200).json({
            quiz: {
                phaseTitle: phase.title,
                topics: phase.topics,
                questions: parsed.questions.slice(0, 5),
            },
        });
    } catch (error) {
        console.error("[quizController.generatePhaseQuiz]", error.message);
        next(error);
    }
};

// ══════════════════════════════════════════════════════════════════
// POST /api/roadmap/:id/phase/:phaseIndex/quiz/submit
// Submits the quiz result and updates mastery engine.
// Body: { correctAnswers, wrongAnswers, totalQuestions }
// ══════════════════════════════════════════════════════════════════
exports.submitPhaseQuizResult = async (req, res, next) => {
    try {
        const { id, phaseIndex } = req.params;
        const { correctAnswers, wrongAnswers, totalQuestions } = req.body;
        const Roadmap = require("../models/Roadmap");

        const roadmap = await Roadmap.findOne({ _id: id, userId: req.user._id });
        if (!roadmap) { res.status(404); throw new Error("Roadmap not found."); }

        const idx = Number(phaseIndex);
        const phase = roadmap.phases[idx];
        if (!phase) { res.status(400); throw new Error("Invalid phase index."); }

        const correct = Math.max(0, Number(correctAnswers) || 0);
        const wrong = Math.max(0, Number(wrongAnswers) || 0);
        const total = Math.max(1, Number(totalQuestions) || 5);

        // Update mastery for each topic in the phase
        const updates = phase.topics.map((topic) =>
            trackQuizResult({
                userId: req.user._id,
                topic: topic.toLowerCase().trim(),
                correctAnswers: correct,
                wrongAnswers: wrong,
                totalQuestions: total,
            }).catch((err) => console.warn("[submitPhaseQuizResult] mastery update failed:", err.message))
        );
        await Promise.allSettled(updates);

        const accuracy = Math.round((correct / total) * 100);
        return res.status(200).json({ success: true, accuracy });
    } catch (error) {
        console.error("[quizController.submitPhaseQuizResult]", error.message);
        next(error);
    }
};

