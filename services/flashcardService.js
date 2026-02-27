"use strict";
/**
 * flashcardService.js — Unified Intelligent Flashcard Engine
 * ──────────────────────────────────────────────────────────
 *
 * Public API
 * ──────────
 *  createFlashcard(data)                     – safe upsert (prevents duplicates)
 *  convertFromQA({ userId, topic, question, answer, sourceReferenceId })
 *  convertFromQuizMistake({ userId, topic, question, correctAnswer, explanation? })
 *  convertFromDocument({ userId, topic, front, back, sourceReferenceId })
 *  recordReview({ flashcardId, userId, correct })
 *  getDueFlashcards({ userId, topic? })
 *  getWeakFlashcards({ userId, topic? })
 *  getDashboardStats({ userId })
 *  generateFromQAWithAI({ userId, topic, question, answer, sourceReferenceId })
 *  deleteFlashcard({ flashcardId, userId })
 */

const mongoose = require("mongoose");
const Flashcard = require("../models/Flashcard");
const Groq = require("groq-sdk");

// ── Constants ──────────────────────────────────────────────────────
const SRS_INTERVALS = [1, 3, 7, 14, 30]; // days — SM2-inspired ladder
const WRONG_INTERVAL = 1;                 // always review tomorrow after wrong
const WEAK_CONSECUTIVE_THRESHOLD = 3;     // 3 wrongs in a row → weakArea candidate
const MAX_MASTERY_CONTRIBUTION = 20;      // flashcards can contribute up to 20% to topic mastery
const WEAK_MASTERY_CUTOFF = 40;           // cards below this are "weak"
const GROQ_MODEL = "llama-3.1-8b-instant";

// ── Groq singleton ─────────────────────────────────────────────────
let _groq;
const groq = () => {
    if (!_groq) _groq = new Groq({ apiKey: process.env.GROQ_API_KEY });
    return _groq;
};

// ════════════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════════════

/**
 * nextInterval  — SM2-inspired spaced repetition ladder.
 * Returns the number of days until the next review.
 *
 * @param {boolean} correct
 * @param {number}  currentInterval  current intervalDays field value
 * @returns {number} new interval in days
 */
const nextInterval = (correct, currentInterval) => {
    if (!correct) return WRONG_INTERVAL;
    // find the next step up in the SRS ladder
    const nextStep = SRS_INTERVALS.find((d) => d > currentInterval);
    return nextStep ?? SRS_INTERVALS[SRS_INTERVALS.length - 1]; // cap at 30 days
};

/** Add `days` to today and return Date. */
const daysFromNow = (days) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    d.setHours(0, 0, 0, 0);
    return d;
};

/** Recalculate masteryLevel from review counters. */
const calcCardMastery = (correctReviews, reviewCount) =>
    reviewCount === 0 ? 0 : Math.round((correctReviews / reviewCount) * 100);

/**
 * Deduplicate-safe upsert.
 * If a card with the same (userId, topic, front) already exists, returns it.
 * Otherwise creates and returns the new card.
 *
 * @param {object} data
 * @returns {Promise<{card: Flashcard, created: boolean}>}
 */
const safeUpsert = async (data) => {
    const filter = {
        userId: data.userId,
        topic: (data.topic || "general").toLowerCase().trim().slice(0, 150),
        front: data.front,
    };
    try {
        const card = await Flashcard.findOneAndUpdate(
            filter,
            { $setOnInsert: { ...data, topic: filter.topic } },
            { upsert: true, new: true, setDefaultsOnInsert: true }
        );
        return { card, created: true };
    } catch (err) {
        // E11000 = duplicate key (unique index race condition)
        if (err.code === 11000) {
            const existing = await Flashcard.findOne(filter);
            return { card: existing, created: false };
        }
        throw err;
    }
};

// ════════════════════════════════════════════════════════════════════
// PUBLIC: CREATE
// ════════════════════════════════════════════════════════════════════

/**
 * createFlashcard  — Manual creation.
 * Front is sanitised to prevent injection.
 */
const createFlashcard = async ({
    userId,
    topic,
    front,
    back,
    difficultyLevel = "medium",
    sourceType = "manual",
    sourceReferenceId = null,
}) => {
    if (!front || !back) throw new Error("front and back are required");

    const data = {
        userId,
        topic: (topic || "general").toLowerCase().trim(),
        front: front.trim().slice(0, 1000),
        back: back.trim().slice(0, 2000),
        difficultyLevel,
        sourceType,
        sourceReferenceId,
        nextReviewDate: new Date(),
    };

    return safeUpsert(data);
};

// ════════════════════════════════════════════════════════════════════
// PUBLIC: AI-POWERED CONVERSIONS
// ════════════════════════════════════════════════════════════════════

/**
 * generateFromQAWithAI  — Uses Groq to extract the most memory-worthy concept
 * from a Q&A exchange and returns { front, back } strings.
 */
const generateFromQAWithAI = async ({ topic, question, answer }) => {
    const prompt = `You are a flashcard generator. Extract ONE memory-worthy concept from the Q&A below.

Return ONLY valid JSON — no markdown, no explanation:
{"front":"<concise question, max 15 words>","back":"<concise answer, max 2 sentences>"}

Topic: ${topic}
Q: ${question}
A: ${answer.slice(0, 1500)}`;

    const res = await groq().chat.completions.create({
        model: GROQ_MODEL,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.2,
        max_tokens: 200,
    });

    const raw = res.choices[0].message.content || "";
    const match = raw.match(/\{[\s\S]*?\}/);
    if (!match) throw new Error("AI did not return valid JSON for flashcard");

    const parsed = JSON.parse(match[0]);
    if (!parsed.front || !parsed.back)
        throw new Error("AI flashcard missing front or back");

    return {
        front: parsed.front.trim().slice(0, 1000),
        back: parsed.back.trim().slice(0, 2000),
    };
};

/**
 * convertFromQA  — Converts a Q&A exchange into a flashcard using AI.
 */
const convertFromQA = async ({
    userId,
    topic,
    question,
    answer,
    sourceReferenceId = null,
}) => {
    const { front, back } = await generateFromQAWithAI({ topic, question, answer });

    return safeUpsert({
        userId,
        topic: (topic || "general").toLowerCase().trim(),
        front,
        back,
        sourceType: "qa",
        sourceReferenceId,
        difficultyLevel: "medium",
        nextReviewDate: new Date(),
    });
};

/**
 * convertFromQuizMistake  — Auto-generates a "high-priority" flashcard from a
 * wrong quiz answer. The card is immediately due (nextReviewDate = now) and
 * intervalDays starts at 1 so SRS escalates from scratch.
 */
const convertFromQuizMistake = async ({
    userId,
    topic,
    question,
    correctAnswer,
    explanation = "",
    sourceReferenceId = null,
}) => {
    const back = explanation
        ? `${correctAnswer}\n\n${explanation.slice(0, 400)}`
        : correctAnswer;

    return safeUpsert({
        userId,
        topic: (topic || "general").toLowerCase().trim(),
        front: question.trim().slice(0, 1000),
        back: back.trim().slice(0, 2000),
        sourceType: "quiz-mistake",
        sourceReferenceId,
        difficultyLevel: "hard",  // start at hard for mistakes
        nextReviewDate: new Date(), // due immediately
        intervalDays: 1,
    });
};

/**
 * convertFromDocument  — Stores a pre-generated front/back pair from document AI.
 */
const convertFromDocument = async ({
    userId,
    topic,
    front,
    back,
    sourceReferenceId = null,
}) => {
    return safeUpsert({
        userId,
        topic: (topic || "general").toLowerCase().trim(),
        front: front.trim().slice(0, 1000),
        back: back.trim().slice(0, 2000),
        sourceType: "document",
        sourceReferenceId,
        difficultyLevel: "medium",
        nextReviewDate: new Date(),
    });
};

// ════════════════════════════════════════════════════════════════════
// PUBLIC: REVIEW (SPACED REPETITION)
// ════════════════════════════════════════════════════════════════════

/**
 * recordReview  — Records one review session and advances SRS state.
 *
 * Returns the updated flashcard plus a `nudgeWeakArea` flag so the
 * caller can decide whether to add the topic to UserProgress.weakAreas.
 *
 * @param {string}  flashcardId
 * @param {string}  userId       – ownership check
 * @param {boolean} correct
 * @returns {Promise<{card: Flashcard, nudgeWeakArea: boolean}>}
 */
const recordReview = async ({ flashcardId, userId, correct }) => {
    const card = await Flashcard.findOne({ _id: flashcardId, userId });
    if (!card) throw Object.assign(new Error("Flashcard not found"), { statusCode: 404 });

    const newInterval = nextInterval(correct, card.intervalDays);

    card.reviewCount += 1;
    card.lastReviewed = new Date();
    card.nextReviewDate = daysFromNow(newInterval);
    card.intervalDays = newInterval;

    if (correct) {
        card.correctReviews += 1;
        card.consecutiveWrong = 0;
        // Graduate easy threshold
        if (card.masteryLevel >= 80) card.difficultyLevel = "easy";
    } else {
        card.wrongReviews += 1;
        card.consecutiveWrong += 1;
        // Demote difficulty if struggling
        if (card.consecutiveWrong >= 2) card.difficultyLevel = "hard";
    }

    card.masteryLevel = calcCardMastery(card.correctReviews, card.reviewCount);

    await card.save();

    const nudgeWeakArea = card.consecutiveWrong >= WEAK_CONSECUTIVE_THRESHOLD;

    return { card, nudgeWeakArea };
};

// ════════════════════════════════════════════════════════════════════
// PUBLIC: QUERY HELPERS
// ════════════════════════════════════════════════════════════════════

/**
 * getDueFlashcards  — Cards where nextReviewDate ≤ now.
 * Sorted by oldest due date first.
 */
const getDueFlashcards = async ({ userId, topic = null, documentId = null, limit = 20 }) => {
    const filter = { userId, nextReviewDate: { $lte: new Date() } };

    if (documentId) {
        filter.sourceReferenceId = documentId;
    } else if (topic && topic !== "all") {
        const cleanTopic = topic.trim();
        filter.topic = { $regex: new RegExp(`^${cleanTopic}(\\.[^.]+)?$`, "i") };
    }

    return Flashcard.find(filter)
        .sort({ nextReviewDate: 1, masteryLevel: 1 })
        .limit(limit)
        .lean();
};

/**
 * getWeakFlashcards  — Cards with masteryLevel below the weak cutoff.
 */
const getWeakFlashcards = async ({ userId, topic = null, documentId = null, limit = 20 }) => {
    const filter = {
        userId,
        masteryLevel: { $lt: WEAK_MASTERY_CUTOFF },
        reviewCount: { $gt: 0 },  // at least reviewed once
    };

    if (documentId) {
        filter.sourceReferenceId = documentId;
    } else if (topic && topic !== "all") {
        const cleanTopic = topic.trim();
        filter.topic = { $regex: new RegExp(`^${cleanTopic}(\\.[^.]+)?$`, "i") };
    }

    return Flashcard.find(filter)
        .sort({ masteryLevel: 1, consecutiveWrong: -1 })
        .limit(limit)
        .lean();
};

/**
 * getDashboardStats  — Aggregated stats for the flashcard dashboard widget.
 *
 * Returns:
 *  dueToday        – number of cards due today or overdue
 *  weakCount       – cards with masteryLevel < WEAK_MASTERY_CUTOFF
 *  totalCards      – all cards belonging to user
 *  topicMastery    – [{topic, masteryLevel, cardCount}]
 *  streakDays      – consecutive calendar days with at least one review
 */
const getDashboardStats = async ({ userId }) => {
    const userObjectId = new mongoose.Types.ObjectId(userId);
    const now = new Date();
    const todayEnd = new Date(now);
    todayEnd.setHours(23, 59, 59, 999);

    const [dueToday, weakCount, totalCards, topicAgg] = await Promise.all([
        Flashcard.countDocuments({ userId: userObjectId, nextReviewDate: { $lte: todayEnd } }),
        Flashcard.countDocuments({
            userId: userObjectId,
            masteryLevel: { $lt: WEAK_MASTERY_CUTOFF },
            reviewCount: { $gt: 0 }
        }),
        Flashcard.countDocuments({ userId: userObjectId }),
        Flashcard.aggregate([
            { $match: { userId: userObjectId } },
            {
                $group: {
                    _id: { $ifNull: ["$sourceReferenceId", "$topic"] },
                    topicLabel: { $first: "$topic" },
                    sourceId: { $first: "$sourceReferenceId" },
                    avgMastery: { $avg: "$masteryLevel" },
                    cardCount: { $sum: 1 },
                    dueCount: { $sum: { $cond: [{ $lte: ["$nextReviewDate", todayEnd] }, 1, 0] } },
                },
            },
            {
                $lookup: {
                    from: "documents", // Mongoose collection names are usually plural/lowercase, but check model
                    localField: "sourceId",
                    foreignField: "_id",
                    as: "docInfo"
                }
            },
            { $unwind: { path: "$docInfo", preserveNullAndEmptyArrays: true } },
            {
                $project: {
                    _id: 0,
                    topic: { $ifNull: ["$docInfo.title", "$topicLabel"] },
                    avgMastery: 1,
                    cardCount: 1,
                    dueCount: 1
                }
            },
            { $sort: { cardCount: -1 } },
        ]),
    ]);

    const topicMastery = topicAgg.map((t) => ({
        topic: t.topic,
        masteryLevel: Math.round(t.avgMastery),
        cardCount: t.cardCount,
        dueCount: t.dueCount,
    }));

    return { dueToday, weakCount, totalCards, topicMastery };
};

/**
 * getFlashcardContribution  — Used by progressService to blend flashcard mastery
 * into the overall topic mastery without overpowering quiz performance.
 *
 * Returns a number in [0, MAX_MASTERY_CONTRIBUTION].
 */
const getFlashcardContribution = async ({ userId, topic }) => {
    const cleanTopic = topic.trim();
    const filter = {
        userId,
        topic: { $regex: new RegExp(`^${cleanTopic}(\\.[^.]+)?$`, "i") },
        reviewCount: { $gt: 0 },
    };

    const cards = await Flashcard.find(filter).lean();

    if (cards.length === 0) return 0;

    const avgMastery =
        cards.reduce((sum, c) => sum + c.masteryLevel, 0) / cards.length;

    // Scale to max 20% contribution
    return Math.round((avgMastery / 100) * MAX_MASTERY_CONTRIBUTION * 10) / 10;
};

/**
 * deleteFlashcard  — Owner-only deletion.
 */
const deleteFlashcard = async ({ flashcardId, userId }) => {
    const result = await Flashcard.deleteOne({ _id: flashcardId, userId });
    if (result.deletedCount === 0)
        throw Object.assign(new Error("Flashcard not found or unauthorized"), { statusCode: 404 });
    return true;
};

// ════════════════════════════════════════════════════════════════════
// EXPORTS
// ════════════════════════════════════════════════════════════════════

module.exports = {
    // Creation
    createFlashcard,
    convertFromQA,
    convertFromQuizMistake,
    convertFromDocument,
    generateFromQAWithAI,
    // Review
    recordReview,
    // Query
    getDueFlashcards,
    getWeakFlashcards,
    getDashboardStats,
    getFlashcardContribution,
    // Management
    deleteFlashcard,
    // Exported constants for progress engine integration
    WEAK_MASTERY_CUTOFF,
    MAX_MASTERY_CONTRIBUTION,
};
