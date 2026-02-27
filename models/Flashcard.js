"use strict";
/**
 * Flashcard.js  — Unified Intelligent Flashcard Engine model
 *
 * Fields
 * ──────
 *  userId             Owner of the flashcard
 *  topic              Normalised lowercase topic string (matches UserProgress.topic)
 *  front              The question / prompt shown face-up
 *  back               The answer / explanation shown face-down
 *  sourceType         How the flashcard was created
 *  sourceReferenceId  ObjectId of the originating document, quiz, conversation, etc.
 *  difficultyLevel    Manually or automatically assigned
 *  masteryLevel       (correctReviews / reviewCount) × 100
 *  reviewCount        Total review sessions for this card
 *  correctReviews     Times the user marked "correct"
 *  wrongReviews       Times the user marked "wrong"
 *  consecutiveWrong   Current streak of wrong answers (used for weak-area flagging)
 *  nextReviewDate     SRS-scheduled next review time
 *  lastReviewed       Timestamp of most recent review
 *  intervalDays       Current SRS interval in days
 */

const mongoose = require("mongoose");

const flashcardSchema = new mongoose.Schema(
    {
        // ── ownership ──────────────────────────────────────────────
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            index: true,
        },

        // ── content ────────────────────────────────────────────────
        topic: {
            type: String,
            required: true,
            trim: true,
            lowercase: true,
            maxlength: 150,
        },
        front: {
            type: String,
            required: true,
            trim: true,
            maxlength: 1000,
        },
        back: {
            type: String,
            required: true,
            trim: true,
            maxlength: 2000,
        },

        // ── provenance ─────────────────────────────────────────────
        sourceType: {
            type: String,
            enum: ["manual", "qa", "quiz-mistake", "document", "interview", "exam-answer"],
            default: "manual",
        },
        sourceReferenceId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Document",
            default: null,
            index: true
        },

        // ── difficulty ─────────────────────────────────────────────
        difficultyLevel: {
            type: String,
            enum: ["easy", "medium", "hard"],
            default: "medium",
        },

        // ── spaced repetition ──────────────────────────────────────
        intervalDays: { type: Number, default: 1 },
        nextReviewDate: {
            type: Date,
            default: () => new Date(), // due immediately when created
        },
        lastReviewed: { type: Date, default: null },

        // ── mastery metrics ────────────────────────────────────────
        masteryLevel: { type: Number, default: 0, min: 0, max: 100 },
        reviewCount: { type: Number, default: 0, min: 0 },
        correctReviews: { type: Number, default: 0, min: 0 },
        wrongReviews: { type: Number, default: 0, min: 0 },
        consecutiveWrong: { type: Number, default: 0, min: 0 },
    },
    {
        timestamps: true,
        // keep the legacy "user" / "document" / "question" / "answer"
        // virtual aliases so existing document-flashcard API still works:
        toJSON: { virtuals: true },
        toObject: { virtuals: true },
    }
);

// ── Compound indexes for all common query patterns ─────────────────
flashcardSchema.index({ userId: 1, topic: 1 });
flashcardSchema.index({ userId: 1, nextReviewDate: 1 });
flashcardSchema.index({ userId: 1, topic: 1, nextReviewDate: 1 });
flashcardSchema.index({ userId: 1, sourceReferenceId: 1 });
flashcardSchema.index({ userId: 1, masteryLevel: 1 });
// Deduplication: same user + same front question in same topic
flashcardSchema.index(
    { userId: 1, topic: 1, front: 1 },
    { unique: true, collation: { locale: "en", strength: 2 } }
);

// ── Virtuals for legacy backward-compatibility ─────────────────────
// Old API used `question` / `answer` / `user` — expose them as aliases
flashcardSchema.virtual("question").get(function () { return this.front; });
flashcardSchema.virtual("answer").get(function () { return this.back; });
flashcardSchema.virtual("user").get(function () { return this.userId; });

module.exports = mongoose.model("Flashcard", flashcardSchema);