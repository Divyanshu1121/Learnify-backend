/**
 * UserProgress.js
 * ──────────────────────────────────────────────────────────────────
 * Learnify — Learning Intelligence Engine
 * Tracks per-user, per-topic learning confidence across 4 activities:
 *   Quiz performance · Chat engagement · Document Q&A · Coding exercises
 *
 * Mastery formula (enforced in progressService):
 *   masteryScore =
 *     (quizAccuracy    × 0.40) +
 *     (engagementScore × 0.25) +
 *     (documentAccuracy× 0.20) +
 *     (consistencyScore× 0.15)
 *
 * Unique constraint: one document per (userId, topic) pair.
 * ──────────────────────────────────────────────────────────────────
 */

"use strict";

const mongoose = require("mongoose");

const userProgressSchema = new mongoose.Schema(
    {
        // ── Identity ─────────────────────────────────────────────
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
        },
        topic: {
            type: String,
            required: true,
            trim: true,
            maxlength: 150,
        },

        // ── Quiz Stats ───────────────────────────────────────────
        quizzesTaken: {
            type: Number,
            default: 0,
            min: 0,
        },
        totalQuestions: {
            type: Number,
            default: 0,
            min: 0,
        },
        correctAnswers: {
            type: Number,
            default: 0,
            min: 0,
        },

        // ── Chat Engagement ──────────────────────────────────────
        questionsAsked: {
            type: Number,
            default: 0,
            min: 0,
        },
        /**
         * A "deep question" is one where the user sends a long message
         * (> DEEP_QUESTION_THRESHOLD chars) or follows up on the previous
         * assistant response, signalling active, reflective learning.
         */
        deepQuestions: {
            type: Number,
            default: 0,
            min: 0,
        },

        // ── Document Q&A ─────────────────────────────────────────
        documentQueries: {
            type: Number,
            default: 0,
            min: 0,
        },
        /**
         * Incremented when the user marks a RAG answer as helpful.
         * Drives the documentAccuracy component of masteryScore.
         */
        documentCorrectResponses: {
            type: Number,
            default: 0,
            min: 0,
        },

        // ── Coding ───────────────────────────────────────────────
        codingExercisesCompleted: {
            type: Number,
            default: 0,
            min: 0,
        },

        // ── Mastery & Diagnostics ─────────────────────────────────
        masteryScore: {
            type: Number,
            default: 0,
            min: 0,
            max: 100,
        },
        weakAreas: {
            type: [String],
            default: [],
        },
        /**
         * Rolling counter of consecutive quiz attempts where wrong > correct.
         * Reset on a passing attempt; triggers weak-area flagging at threshold.
         */
        consecutiveWrong: {
            type: Number,
            default: 0,
            min: 0,
        },
        lastActivity: {
            type: Date,
            default: Date.now,
        },
    },
    {
        timestamps: true,
    }
);

// ── Indexes ───────────────────────────────────────────────────────
// Unique compound index: one record per user per topic
userProgressSchema.index({ userId: 1, topic: 1 }, { unique: true });
// Dashboard queries sorted by mastery
userProgressSchema.index({ userId: 1, masteryScore: -1 });

module.exports = mongoose.model("UserProgress", userProgressSchema);
