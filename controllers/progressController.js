/**
 * progressController.js
 * ──────────────────────────────────────────────────────────────────
 * Handles all /api/progress routes.
 * Delegates all business logic to progressService.
 * ──────────────────────────────────────────────────────────────────
 */

"use strict";

const {
    trackQuestion,
    trackQuizResult,
    getProgressByTopic,
    getDashboard,
    extractTopic,
} = require("../services/progressService");

// ══════════════════════════════════════════════════════════════════
// POST /api/progress/update-question
// Body: { message, topic? }
//
// Called when a user sends a chat message.
// If topic is omitted, extract it automatically from message.
// ══════════════════════════════════════════════════════════════════
exports.updateQuestion = async (req, res, next) => {
    try {
        const { message, topic } = req.body;

        if (!message && !topic) {
            res.status(400);
            throw new Error("Either message or topic is required.");
        }

        const resolvedTopic = topic ? topic.trim() : extractTopic(message);

        const progress = await trackQuestion({
            userId: req.user._id,
            topic: resolvedTopic,
        });

        return res.status(200).json({
            topic: progress.topic,
            masteryScore: progress.masteryScore,
            questionsAsked: progress.questionsAsked,
            lastStudied: progress.lastStudied,
        });
    } catch (error) {
        console.error("[progressController.updateQuestion]", error.message);
        next(error);
    }
};

// ══════════════════════════════════════════════════════════════════
// POST /api/progress/update-quiz
// Body: {
//   topic           : string  (required)
//   correctAnswers  : number  (required)
//   wrongAnswers    : number  (required)
//   totalQuestions  : number  (required)
//   weakConcept     : string  (optional — specific failing concept)
// }
// ══════════════════════════════════════════════════════════════════
exports.updateQuiz = async (req, res, next) => {
    try {
        const { topic, correctAnswers, wrongAnswers, totalQuestions, weakConcept } = req.body;

        if (!topic) {
            res.status(400);
            throw new Error("topic is required.");
        }

        const correct = Number(correctAnswers);
        const wrong = Number(wrongAnswers);
        const total = Number(totalQuestions);

        if (isNaN(correct) || isNaN(wrong) || isNaN(total) || total <= 0) {
            res.status(400);
            throw new Error("correctAnswers, wrongAnswers, and totalQuestions must be valid positive numbers.");
        }

        if (correct + wrong > total) {
            res.status(400);
            throw new Error("correctAnswers + wrongAnswers cannot exceed totalQuestions.");
        }

        const progress = await trackQuizResult({
            userId: req.user._id,
            topic,
            correctAnswers: correct,
            wrongAnswers: wrong,
            totalQuestions: total,
            weakConcept: weakConcept || null,
        });

        return res.status(200).json({
            topic: progress.topic,
            masteryScore: progress.masteryScore,
            quizzesTaken: progress.quizzesTaken,
            correctAnswers: progress.correctAnswers,
            wrongAnswers: progress.wrongAnswers,
            weakAreas: progress.weakAreas,
        });
    } catch (error) {
        console.error("[progressController.updateQuiz]", error.message);
        next(error);
    }
};

// ══════════════════════════════════════════════════════════════════
// GET /api/progress/dashboard
// Returns aggregated progress across ALL topics for the user.
// ══════════════════════════════════════════════════════════════════
exports.getDashboard = async (req, res, next) => {
    try {
        const dashboard = await getDashboard({ userId: req.user._id });
        return res.status(200).json(dashboard);
    } catch (error) {
        console.error("[progressController.getDashboard]", error.message);
        next(error);
    }
};

// ══════════════════════════════════════════════════════════════════
// GET /api/progress/:topic
// Returns progress for a single topic.
// :topic is URL-encoded (e.g. "binary%20search")
// ══════════════════════════════════════════════════════════════════
exports.getTopicProgress = async (req, res, next) => {
    try {
        const topic = decodeURIComponent(req.params.topic).trim().toLowerCase();

        if (!topic) {
            res.status(400);
            throw new Error("topic param is required.");
        }

        const progress = await getProgressByTopic({ userId: req.user._id, topic });

        if (!progress) {
            return res.status(404).json({
                message: `No progress data found for topic "${topic}". Start studying to generate data.`,
            });
        }

        return res.status(200).json({ progress });
    } catch (error) {
        console.error("[progressController.getTopicProgress]", error.message);
        next(error);
    }
};
