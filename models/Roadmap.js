/**
 * Roadmap.js
 * ──────────────────────────────────────────────────────────────────
 * Learnify — AI Study Roadmap
 * Stores AI-generated study roadmaps per user, with per-phase
 * completion tracking and mastery-engine linkage.
 * ──────────────────────────────────────────────────────────────────
 */

"use strict";

const mongoose = require("mongoose");

const phaseSchema = new mongoose.Schema(
    {
        weekLabel: { type: String, required: true, trim: true },   // "Week 1"
        title: { type: String, required: true, trim: true },       // "JS Fundamentals"
        topics: { type: [String], default: [] },                   // ["Closures", "ES6"]
        activities: { type: [String], default: [] },               // ["Read MDN", "Quiz"]
        completed: { type: Boolean, default: false },
        completedAt: { type: Date, default: null },
        masteryLinked: { type: Boolean, default: false },          // true once mastery updated
    },
    { _id: true }
);

const roadmapSchema = new mongoose.Schema(
    {
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            index: true,
        },
        goal: {
            type: String,
            required: true,
            trim: true,
            maxlength: 300,
        },
        durationDays: {
            type: Number,
            required: true,
            min: 1,
            max: 365,
        },
        status: {
            type: String,
            enum: ["active", "completed", "archived"],
            default: "active",
        },
        phases: [phaseSchema],
        completedPhases: { type: Number, default: 0 },
    },
    { timestamps: true }
);

// Virtual: overall progress percentage
roadmapSchema.virtual("progressPct").get(function () {
    if (!this.phases.length) return 0;
    return Math.round((this.completedPhases / this.phases.length) * 100);
});

roadmapSchema.set("toJSON", { virtuals: true });
roadmapSchema.set("toObject", { virtuals: true });

module.exports = mongoose.model("Roadmap", roadmapSchema);
