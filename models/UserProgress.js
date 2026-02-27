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

        // ── Exam Q&A Engine ──────────────────────────────────────
        examAnswersGenerated: {
            type: Number,
            default: 0,
            min: 0,
        },
        totalMarksAttempted: {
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
        /**
         * Accumulated mastery contribution from flashcard reviews.
         * Flashcards can add up to 20 points; this is tracked separately
         * so it does not overpower the quiz-accuracy component.
         */
        flashcardMasteryContrib: {
            type: Number,
            default: 0,
            min: 0,
            max: 20,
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
