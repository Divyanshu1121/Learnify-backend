const fs = require("fs");
const path = require("path");
const pdfParse = require("pdf-parse");
const Document = require("../models/Document");
const Quiz = require("../models/Quiz");
const Groq = require("groq-sdk");
const { trackQuizResult } = require("../services/progressService");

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

        // ── Track quiz progress (fire-and-forget) ────────────────
        const total = Number(totalQuestions);
        if (total > 0) {
            const derivedTopic = quiz.document?.title
                ? quiz.document.title.toLowerCase().trim().slice(0, 150)
                : "general";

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
