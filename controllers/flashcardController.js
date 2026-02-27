"use strict";
/**
 * flashcardController.js  — Unified Intelligent Flashcard Engine
 * ───────────────────────────────────────────────────────────────
 *
 * Routes wired in flashcardRoutes.js:
 *
 *   POST   /api/flashcards/create       → createFlashcard
 *   POST   /api/flashcards/convert      → convertToFlashcard  (Q&A → FC via AI)
 *   POST   /api/flashcards/review       → reviewFlashcard
 *   GET    /api/flashcards              → listFlashcards      (?filter=due|weak|all, &topic=)
 *   GET    /api/flashcards/dashboard    → flashcardDashboard
 *   DELETE /api/flashcards/:id          → deleteFlashcard
 *
 * ── Legacy document-flashcard API (kept for backward compatibility) ──
 *   POST   /api/flashcards/generate/:documentId  → generateFlashcards (old)
 *   GET    /api/flashcards/:documentId           → getFlashcardsByDocument (old)
 *   DELETE /api/flashcards/clear/:documentId     → clearFlashcards (old)
 */

const mongoose = require("mongoose");
const Flashcard = require("../models/Flashcard");
const Document = require("../models/Document");
const flashSvc = require("../services/flashcardService");
const progressSvc = require("../services/progressService");
const { checkLimit, incrementUsage } = require("../services/subscriptionService");

// ════════════════════════════════════════════════════════════════════
// HELPER — tiny async wrapper so we can call progressSvc.trackFlashcard
// without crashing the response if progress update fails.
// ════════════════════════════════════════════════════════════════════

const silentProgress = (fn, args) =>
    fn(args).catch((err) =>
        console.warn("[flashcardController] progress update failed:", err.message)
    );

// ════════════════════════════════════════════════════════════════════
// INTELLIGENT FLASHCARD API  (new)
// ════════════════════════════════════════════════════════════════════

/**
 * POST /api/flashcards/create
 * Body: { topic, front, back, difficultyLevel?, sourceType? }
 */
exports.createFlashcard = async (req, res, next) => {
    try {
        const { topic, front, back, difficultyLevel, sourceType } = req.body;
        if (!topic || !front || !back) {
            res.status(400);
            throw new Error("topic, front, and back are required");
        }

        const { card, created } = await flashSvc.createFlashcard({
            userId: req.user._id,
            topic,
            front,
            back,
            difficultyLevel,
            sourceType,
        });

        return res.status(created ? 201 : 200).json({
            success: true,
            created,
            flashcard: card,
        });
    } catch (err) {
        next(err);
    }
};

/**
 * POST /api/flashcards/convert
 * Body: { topic, question, answer, sourceReferenceId? }
 *
 * Uses Groq AI to extract a memory-worthy concept from a Q&A exchange.
 */
exports.convertToFlashcard = async (req, res, next) => {
    try {
        const { topic, question, answer, sourceReferenceId } = req.body;
        if (!topic || !question || !answer) {
            res.status(400);
            throw new Error("topic, question, and answer are required");
        }

        const { card, created } = await flashSvc.convertFromQA({
            userId: req.user._id,
            topic,
            question,
            answer,
            sourceReferenceId: sourceReferenceId || null,
        });

        return res.status(created ? 201 : 200).json({
            success: true,
            created,
            flashcard: card,
            message: created
                ? "Flashcard created and scheduled for review."
                : "A flashcard for this concept already exists.",
        });
    } catch (err) {
        next(err);
    }
};

/**
 * POST /api/flashcards/review
 * Body: { flashcardId, correct: true|false }
 *
 * Records one review session, advances SRS, and nudges topic mastery
 * in the Progress engine (max 20% influence).
 */
exports.reviewFlashcard = async (req, res, next) => {
    try {
        const { flashcardId, correct } = req.body;
        if (!flashcardId || correct === undefined) {
            res.status(400);
            throw new Error("flashcardId and correct (boolean) are required");
        }

        const { card, nudgeWeakArea } = await flashSvc.recordReview({
            flashcardId,
            userId: req.user._id,
            correct: Boolean(correct),
        });

        // ── Integrate with Progress Engine (async, non-blocking) ────
        // Flashcard reviews contribute a small mastery nudge (max 20 pts)
        // and may flag a weak area if repeated failures detected.
        silentProgress(progressSvc.trackFlashcardReview, {
            userId: req.user._id,
            topic: card.topic,
            correct: Boolean(correct),
            nudgeWeakArea,
        });

        return res.json({
            success: true,
            flashcard: card,
            scheduleInfo: {
                nextReviewDate: card.nextReviewDate,
                intervalDays: card.intervalDays,
                masteryLevel: card.masteryLevel,
            },
        });
    } catch (err) {
        if (err.statusCode) res.status(err.statusCode);
        next(err);
    }
};

/**
 * GET /api/flashcards
 * Query: ?filter=due|weak|all  &topic=<string>  &limit=<number>
 */
exports.listFlashcards = async (req, res, next) => {
    try {
        const { filter = "all", topic, limit = "20", documentId } = req.query;
        const userId = req.user._id;
        const limitInt = Math.min(parseInt(limit, 10) || 20, 100);

        let flashcards;

        if (filter === "due") {
            flashcards = await flashSvc.getDueFlashcards({ userId, topic, documentId, limit: limitInt });
        } else if (filter === "weak") {
            flashcards = await flashSvc.getWeakFlashcards({ userId, topic, documentId, limit: limitInt });
        } else {
            // "all" — paginated
            const mongoFilter = { userId };

            // Priority: if we have sourceReferenceId (documentId), use it exclusively
            if (documentId) {
                mongoFilter.sourceReferenceId = documentId;
            } else if (topic && topic !== "all") {
                const cleanTopic = topic.trim();
                // Match exact or without extension, case-insensitive
                mongoFilter.topic = { $regex: new RegExp(`^${cleanTopic}(\\.[^.]+)?$`, "i") };
            }

            flashcards = await Flashcard.find(mongoFilter)
                .sort({ nextReviewDate: 1, masteryLevel: 1 })
                .limit(limitInt)
                .lean();
        }

        return res.json({
            success: true,
            count: flashcards.length,
            filter,
            flashcards,
        });
    } catch (err) {
        next(err);
    }
};

/**
 * GET /api/flashcards/dashboard
 * Returns due count, weak count, topic mastery breakdown for the sidebar widget.
 */
exports.flashcardDashboard = async (req, res, next) => {
    try {
        const stats = await flashSvc.getDashboardStats({ userId: req.user._id });
        return res.json({ success: true, ...stats });
    } catch (err) {
        next(err);
    }
};

/**
 * DELETE /api/flashcards/:id
 */
exports.deleteFlashcard = async (req, res, next) => {
    try {
        await flashSvc.deleteFlashcard({
            flashcardId: req.params.id,
            userId: req.user._id,
        });
        return res.json({ success: true, message: "Flashcard deleted." });
    } catch (err) {
        if (err.statusCode) res.status(err.statusCode);
        next(err);
    }
};

// ════════════════════════════════════════════════════════════════════
// LEGACY DOCUMENT-FLASHCARD API  (backward compatible)
// ════════════════════════════════════════════════════════════════════

const fs = require("fs");
const path = require("path");
const pdfParse = require("pdf-parse");
const Groq = require("groq-sdk");

/**
 * POST /api/flashcards/generate/:documentId
 * Kept for the existing document flashcard flow.
 * Cards are now saved with full SRS fields via the new model.
 */
exports.generateFlashcards = async (req, res, next) => {
    try {
        const doc = await Document.findOne({
            _id: req.params.documentId,
            user: req.user._id,
        });
        if (!doc) {
            res.status(404);
            throw new Error("Document not found or unauthorized access");
        }

        const pdfPath = path.resolve(__dirname, "..", doc.filepath);
        if (!fs.existsSync(pdfPath)) {
            res.status(400);
            throw new Error("Physical PDF file missing on server");
        }

        try { checkLimit(req.user, "flashcards"); } catch (e) { res.status(403); throw e; }

        const buffer = fs.readFileSync(pdfPath);
        const pdfData = await pdfParse(buffer);
        const text = pdfData.text.slice(0, 6000);

        const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
        const completion = await groq.chat.completions.create({
            model: "llama-3.1-8b-instant",
            messages: [
                {
                    role: "system",
                    content:
                        'Generate 5 flashcards. Respond ONLY with a JSON array: [{"question":"...","answer":"..."}]',
                },
                { role: "user", content: text },
            ],
            temperature: 0.3,
        });

        const raw = completion.choices[0].message.content;
        const jsonMatch = raw.match(/\[[\s\S]*\]/);
        if (!jsonMatch) throw new Error("AI returned invalid data format");
        const parsed = JSON.parse(jsonMatch[0]);

        const topic = (doc.title || doc.filename || "document")
            .toLowerCase()
            .trim()
            .replace(/\.[^.]+$/, "");

        // Save via new service so SRS fields are populated
        const saved = await Promise.all(
            parsed.map((f) =>
                flashSvc
                    .convertFromDocument({
                        userId: req.user._id,
                        topic,
                        front: f.question,
                        back: f.answer,
                        sourceReferenceId: doc._id,
                    })
                    .then(({ card }) => card)
                    .catch(() => null)
            )
        );

        await incrementUsage(req.user, "flashcards");

        return res.json({ success: true, flashcards: saved.filter(Boolean) });
    } catch (err) {
        next(err);
    }
};

/**
 * GET /api/flashcards/:documentId
 */
exports.getFlashcardsByDocument = async (req, res, next) => {
    try {
        try { checkLimit(req.user, "flashcards"); } catch (e) { res.status(403); throw e; }

        const flashcards = await Flashcard.find({
            userId: req.user._id,
            sourceReferenceId: req.params.documentId,
            sourceType: "document",
        }).lean();

        return res.json({ success: true, flashcards });
    } catch (err) {
        next(err);
    }
};

/**
 * DELETE /api/flashcards/clear/:documentId
 */
exports.clearFlashcards = async (req, res, next) => {
    try {
        await Flashcard.deleteMany({
            userId: req.user._id,
            sourceReferenceId: req.params.documentId,
        });
        return res.json({ success: true, message: "Flashcards cleared successfully" });
    } catch (err) {
        next(err);
    }
};