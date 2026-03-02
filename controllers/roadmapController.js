/**
 * roadmapController.js
 * ──────────────────────────────────────────────────────────────────
 * Handles all /api/roadmap routes.
 * Delegates all business logic to roadmapService.
 * ──────────────────────────────────────────────────────────────────
 */

"use strict";

const {
    generateRoadmap,
    getUserRoadmaps,
    getRoadmapById,
    completePhase,
    deleteRoadmap,
} = require("../services/roadmapService");
const { checkLimit, incrementUsage } = require("../services/subscriptionService");

// ══════════════════════════════════════════════════════════════════
// POST /api/roadmap/generate
// Body: { goal: string, durationDays: number }
// ══════════════════════════════════════════════════════════════════
exports.generate = async (req, res, next) => {
    try {
        const { goal, durationDays } = req.body;

        if (!goal || typeof goal !== "string" || goal.trim().length < 5) {
            res.status(400);
            throw new Error("goal must be a string of at least 5 characters.");
        }

        const days = Number(durationDays) || 30;
        if (days < 1 || days > 365) {
            res.status(400);
            throw new Error("durationDays must be between 1 and 365.");
        }

        try {
            checkLimit(req.user, 'roadmaps');
        } catch (e) {
            return res.status(403).json({ success: false, message: e.message });
        }

        const roadmap = await generateRoadmap({
            userId: req.user._id,
            goal: goal.trim(),
            durationDays: days,
        });

        await incrementUsage(req.user, 'roadmaps');

        return res.status(201).json({ roadmap });
    } catch (error) {
        console.error("[roadmapController.generate]", error.message);
        if (error.status) res.status(error.status);
        next(error);
    }
};

// ══════════════════════════════════════════════════════════════════
// GET /api/roadmap
// Returns all roadmaps for the authenticated user.
// ══════════════════════════════════════════════════════════════════
exports.list = async (req, res, next) => {
    try {
        const roadmaps = await getUserRoadmaps(req.user._id);
        return res.status(200).json({ roadmaps });
    } catch (error) {
        console.error("[roadmapController.list]", error.message);
        next(error);
    }
};

// ══════════════════════════════════════════════════════════════════
// GET /api/roadmap/:id
// Returns a single roadmap by ID.
// ══════════════════════════════════════════════════════════════════
exports.getOne = async (req, res, next) => {
    try {
        const roadmap = await getRoadmapById({
            userId: req.user._id,
            roadmapId: req.params.id,
        });
        return res.status(200).json({ roadmap });
    } catch (error) {
        console.error("[roadmapController.getOne]", error.message);
        if (error.status) res.status(error.status);
        next(error);
    }
};

// ══════════════════════════════════════════════════════════════════
// PATCH /api/roadmap/:id/phase/:phaseIndex/complete
// Marks a specific phase as complete and fires mastery updates.
// ══════════════════════════════════════════════════════════════════
exports.markPhaseComplete = async (req, res, next) => {
    try {
        const roadmap = await completePhase({
            userId: req.user._id,
            roadmapId: req.params.id,
            phaseIndex: req.params.phaseIndex,
        });
        return res.status(200).json({ roadmap });
    } catch (error) {
        console.error("[roadmapController.markPhaseComplete]", error.message);
        if (error.status) res.status(error.status);
        next(error);
    }
};

// ══════════════════════════════════════════════════════════════════
// DELETE /api/roadmap/:id
// Deletes a roadmap belonging to the user.
// ══════════════════════════════════════════════════════════════════
exports.remove = async (req, res, next) => {
    try {
        await deleteRoadmap({
            userId: req.user._id,
            roadmapId: req.params.id,
        });
        return res.status(200).json({ message: "Roadmap deleted successfully." });
    } catch (error) {
        console.error("[roadmapController.remove]", error.message);
        if (error.status) res.status(error.status);
        next(error);
    }
};
