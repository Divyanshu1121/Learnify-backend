/**
 * progressService.js
 * ──────────────────────────────────────────────────────────────────
 * Learnify — Learning Intelligence Engine  (v2)
 *
 * Public API:
 *   trackQuestion({ userId, topic, message, isFollowUp? })
 *   trackQuizResult({ userId, topic, correctAnswers, wrongAnswers, totalQuestions, weakConcept? })
 *   trackDocumentQuery({ userId, topic, wasHelpful? })
 *   trackCodingExercise({ userId, topic })
 *   getProgressByTopic({ userId, topic })
 *   getDashboard({ userId })
 *   extractTopic(text)
 *
 * Mastery formula (v2):
 *   masteryScore =
 *     (quizAccuracy    × 0.40)   ← correct / total quiz answers (lifetime %)
 *     (engagementScore × 0.25)   ← weighted question depth (caps at 30 total questions)
 *     (documentAccuracy× 0.20)   ← helpful RAG responses / total queries
 *     (consistencyScore× 0.15)   ← quizzes taken (caps at 10)
 * ──────────────────────────────────────────────────────────────────
 */

"use strict";

const UserProgress = require("../models/UserProgress");

// ── Constants ─────────────────────────────────────────────────────
const WEAK_AREA_THRESHOLD = 3;   // consecutive failing quiz rounds before flagging
const WEAK_AREA_PENALTY = 5;   // mastery pts deducted when weakness detected
const MAX_WEAK_AREAS = 10;
const DEEP_QUESTION_THRESHOLD = 120; // chars — messages longer than this = deep question
const ENGAGEMENT_CAP = 30;  // questionsAsked cap for full engagement score
const CONSISTENCY_CAP = 10;  // quizzesTaken cap for full consistency score
const DEEP_QUESTION_BONUS = 1.5; // deep questions counted 1.5× in engagement score

// ── Stop-words for topic extractor ────────────────────────────────
const STOP_WORDS = new Set([
    "what", "is", "are", "how", "does", "do", "why", "when", "where",
    "explain", "tell", "me", "about", "the", "a", "an", "of", "in",
    "on", "to", "can", "you", "i", "we", "it", "give", "show", "please",
    "help", "understand", "define", "difference", "between", "example",
    "examples", "with", "without", "for", "my", "our", "your",
]);

// ════════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════════

/** Clamps a number to [min, max]. */
const clamp = (value, min = 0, max = 100) =>
    Math.min(max, Math.max(min, value));

/**
 * Calculates masteryScore using the 4-component formula.
 *
 * Component breakdown:
 *  ┌──────────────────┬────────┬──────────────────────────────────────────┐
 *  │ Component        │ Weight │ Formula                                  │
 *  ├──────────────────┼────────┼──────────────────────────────────────────┤
 *  │ quizAccuracy     │  40%   │ correctAnswers / totalQuestions × 100     │
 *  │ engagementScore  │  25%   │ weighted(questions, deepQ) / cap × 100   │
 *  │ documentAccuracy │  20%   │ helpfulResponses / documentQueries × 100  │
 *  │ consistencyScore │  15%   │ min(quizzesTaken / cap, 1) × 100          │
 *  └──────────────────┴────────┴──────────────────────────────────────────┘
 *
 * @param {object} p - UserProgress document (or lean plain object)
 * @returns {number} masteryScore rounded to 1 decimal, in [0, 100]
 */
const calcMastery = (p) => {
    // ── Quiz Accuracy (40%) ───────────────────────────────────────
    const totalQ = p.totalQuestions || (p.correctAnswers + (p.totalQuestions - p.correctAnswers));
    const quizAccuracy =
        totalQ > 0 ? (p.correctAnswers / totalQ) * 100 : 0;

    // ── Engagement Score (25%) ────────────────────────────────────
    // Deep questions count 1.5× to reward reflective learning.
    const weightedEngagement =
        (p.questionsAsked - p.deepQuestions) +
        (p.deepQuestions * DEEP_QUESTION_BONUS);
    const engagementScore = Math.min(weightedEngagement / ENGAGEMENT_CAP, 1) * 100;

    // ── Document Accuracy (20%) ───────────────────────────────────
    const documentAccuracy =
        p.documentQueries > 0
            ? (p.documentCorrectResponses / p.documentQueries) * 100
            : 0;

    // ── Consistency Score (15%) ───────────────────────────────────
    const consistencyScore = Math.min(p.quizzesTaken / CONSISTENCY_CAP, 1) * 100;

    const raw =
        quizAccuracy * 0.40 +
        engagementScore * 0.25 +
        documentAccuracy * 0.20 +
        consistencyScore * 0.15;

    return Math.round(clamp(raw) * 10) / 10; // 1 decimal, [0, 100]
};

/**
 * Upserts a UserProgress document (get-or-create, race-condition safe).
 * Uses $setOnInsert so existing docs are only mutated via explicit saves.
 */
const findOrCreateProgress = async (userId, topic) =>
    UserProgress.findOneAndUpdate(
        { userId, topic },
        { $setOnInsert: { userId, topic } },
        { upsert: true, new: true }
    );

// ════════════════════════════════════════════════════════════════
// TOPIC EXTRACTOR
// ════════════════════════════════════════════════════════════════

/**
 * Lightweight keyword extraction — no external NLP dependency.
 * Strips stop-words, returns top 3 meaningful tokens joined by space.
 * "Explain binary search trees" → "binary search trees"
 *
 * @param {string} text
 * @param {string} [fallback="general"]
 * @returns {string}
 */
const extractTopic = (text, fallback = "general") => {
    if (!text || typeof text !== "string") return fallback;

    const words = text
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length > 2 && !STOP_WORDS.has(w));

    return words.length === 0 ? fallback : words.slice(0, 3).join(" ");
};

/**
 * Detects whether a message qualifies as a "deep question":
 *   - Message length exceeds DEEP_QUESTION_THRESHOLD, OR
 *   - Message appears to be a follow-up (starts with follow-up phrases)
 *
 * @param {string} message
 * @param {boolean} [isFollowUp=false] - explicitly marked by caller
 * @returns {boolean}
 */
const isDeepQuestion = (message, isFollowUp = false) => {
    if (isFollowUp) return true;
    if (!message || typeof message !== "string") return false;
    if (message.length > DEEP_QUESTION_THRESHOLD) return true;

    const followUpPhrases = [
        "why does", "can you elaborate", "what do you mean", "how exactly",
        "could you explain", "i don't understand", "what happens if",
        "but what about", "what is the difference", "how is that", "follow up",
    ];
    const lower = message.toLowerCase();
    return followUpPhrases.some((p) => lower.startsWith(p));
};

// ════════════════════════════════════════════════════════════════
// SERVICE FUNCTIONS
// ════════════════════════════════════════════════════════════════

/**
 * A) Track a chat question.
 * Increments questionsAsked (and deepQuestions if applicable).
 *
 * @param {object} params
 * @param {string}  params.userId
 * @param {string}  params.topic       - extracted or explicit topic label
 * @param {string}  [params.message]   - raw message text for deep-Q detection
 * @param {boolean} [params.isFollowUp] - explicitly mark as follow-up
 * @returns {Promise<object>} updated progress document
 */
const trackQuestion = async ({ userId, topic, message = "", isFollowUp = false }) => {
    if (!userId || !topic) throw new Error("trackQuestion: userId and topic are required.");

    const normalised = topic.trim().toLowerCase().slice(0, 150);
    const progress = await findOrCreateProgress(userId, normalised);

    progress.questionsAsked += 1;
    if (isDeepQuestion(message, isFollowUp)) {
        progress.deepQuestions += 1;
    }
    progress.lastActivity = new Date();
    progress.masteryScore = calcMastery(progress);

    await progress.save();
    return progress;
};

/**
 * B) Track a completed quiz attempt.
 * Updates quiz counters, detects weak areas, recalculates mastery.
 *
 * @param {object} params
 * @param {string}  params.userId
 * @param {string}  params.topic
 * @param {number}  params.correctAnswers
 * @param {number}  params.wrongAnswers
 * @param {number}  params.totalQuestions
 * @param {string}  [params.weakConcept]  - specific concept label for weak area tagging
 * @returns {Promise<object>} updated progress document
 */
const trackQuizResult = async ({
    userId,
    topic,
    correctAnswers,
    wrongAnswers,
    totalQuestions,
    weakConcept = null,
}) => {
    if (!userId || !topic) throw new Error("trackQuizResult: userId and topic are required.");

    const normalised = topic.trim().toLowerCase().slice(0, 150);
    const progress = await findOrCreateProgress(userId, normalised);

    // ── Update counters ───────────────────────────────────────────
    progress.quizzesTaken += 1;
    progress.totalQuestions += Math.max(0, totalQuestions);
    progress.correctAnswers += Math.max(0, correctAnswers);
    progress.lastActivity = new Date();

    // ── Consecutive wrong tracking + weak area detection ──────────
    if (wrongAnswers > correctAnswers) {
        progress.consecutiveWrong += 1;
    } else {
        progress.consecutiveWrong = 0;
    }

    if (progress.consecutiveWrong >= WEAK_AREA_THRESHOLD) {
        const label = weakConcept || normalised;
        if (!progress.weakAreas.includes(label)) {
            if (progress.weakAreas.length >= MAX_WEAK_AREAS) progress.weakAreas.shift();
            progress.weakAreas.push(label);
        }
        // Apply penalty before recalculation
        progress.masteryScore = clamp(progress.masteryScore - WEAK_AREA_PENALTY);
        progress.consecutiveWrong = 0;
    }

    // ── Recalculate mastery ───────────────────────────────────────
    progress.masteryScore = calcMastery(progress);

    await progress.save();
    return progress;
};

/**
 * C) Track a RAG document query.
 * Increments documentQueries, and optionally documentCorrectResponses.
 *
 * @param {object}  params
 * @param {string}  params.userId
 * @param {string}  params.topic
 * @param {boolean} [params.wasHelpful=false] - set true when user marks answer helpful
 * @returns {Promise<object>} updated progress document
 */
const trackDocumentQuery = async ({ userId, topic, wasHelpful = false }) => {
    if (!userId || !topic) throw new Error("trackDocumentQuery: userId and topic are required.");

    const normalised = topic.trim().toLowerCase().slice(0, 150);
    const progress = await findOrCreateProgress(userId, normalised);

    progress.documentQueries += 1;
    if (wasHelpful) {
        progress.documentCorrectResponses += 1;
    }
    progress.lastActivity = new Date();
    progress.masteryScore = calcMastery(progress);

    await progress.save();
    return progress;
};

/**
 * D) Track a completed coding exercise.
 *
 * @param {object} params
 * @param {string} params.userId
 * @param {string} params.topic
 * @returns {Promise<object>} updated progress document
 */
const trackCodingExercise = async ({ userId, topic }) => {
    if (!userId || !topic) throw new Error("trackCodingExercise: userId and topic are required.");

    const normalised = topic.trim().toLowerCase().slice(0, 150);
    const progress = await findOrCreateProgress(userId, normalised);

    progress.codingExercisesCompleted += 1;
    progress.lastActivity = new Date();
    progress.masteryScore = calcMastery(progress);

    await progress.save();
    return progress;
};

/**
 * Returns a single topic's progress record for the user.
 */
const getProgressByTopic = async ({ userId, topic }) => {
    if (!userId || !topic) throw new Error("getProgressByTopic: userId and topic are required.");
    const normalised = topic.trim().toLowerCase();
    return UserProgress.findOne({ userId, topic: normalised }).lean();
};

/**
 * Returns aggregated learning dashboard data:
 *   - All topics sorted by masteryScore desc
 *   - Aggregate totals
 *   - Overall weak areas (deduplicated)
 *   - Per-feature totals (quizzes, questions, document queries, coding)
 */
const getDashboard = async ({ userId }) => {
    if (!userId) throw new Error("getDashboard: userId is required.");

    const records = await UserProgress.find({ userId })
        .sort({ masteryScore: -1 })
        .lean();

    if (records.length === 0) {
        return {
            totalTopics: 0,
            averageMastery: 0,
            totalQuestionsAsked: 0,
            totalDeepQuestions: 0,
            totalQuizzesTaken: 0,
            totalDocumentQueries: 0,
            totalCodingExercises: 0,
            overallWeakAreas: [],
            topics: [],
        };
    }

    const sum = (key) => records.reduce((s, r) => s + (r[key] || 0), 0);

    const averageMastery =
        Math.round((sum("masteryScore") / records.length) * 10) / 10;

    const overallWeakAreas = [
        ...new Set(records.flatMap((r) => r.weakAreas)),
    ].slice(0, 20);

    return {
        totalTopics: records.length,
        averageMastery,
        totalQuestionsAsked: sum("questionsAsked"),
        totalDeepQuestions: sum("deepQuestions"),
        totalQuizzesTaken: sum("quizzesTaken"),
        totalDocumentQueries: sum("documentQueries"),
        totalCodingExercises: sum("codingExercisesCompleted"),
        overallWeakAreas,
        topics: records.map(({
            topic, masteryScore, questionsAsked, deepQuestions, quizzesTaken,
            totalQuestions, correctAnswers, documentQueries, documentCorrectResponses,
            codingExercisesCompleted, weakAreas, lastActivity,
        }) => ({
            topic,
            masteryScore,
            questionsAsked,
            deepQuestions,
            quizzesTaken,
            totalQuestions,
            correctAnswers,
            documentQueries,
            documentCorrectResponses,
            codingExercisesCompleted,
            weakAreas,
            lastActivity,
        })),
    };
};

// ── Exports ───────────────────────────────────────────────────────
module.exports = {
    trackQuestion,
    trackQuizResult,
    trackDocumentQuery,
    trackCodingExercise,
    getProgressByTopic,
    getDashboard,
    extractTopic,
    isDeepQuestion,
    // Exposed for unit testing
    calcMastery,
    clamp,
};
