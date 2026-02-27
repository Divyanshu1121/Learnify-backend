"use strict";

const mongoose = require("mongoose");
const ExamAttempt = require("../models/ExamAttempt");

// ── Helper ────────────────────────────────────────────────────────────────────
const safeUserId = (req) => req.user?.id || req.user?._id;

const isValidObjectId = (id) => mongoose.isValidObjectId(id);

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/exam/history
// Returns paginated exam history for the authenticated user.
// Query params: page (default 1), limit (default 10), topic, marks, sort
// ─────────────────────────────────────────────────────────────────────────────
const getHistory = async (req, res) => {
    try {
        const userId = safeUserId(req);
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(50, parseInt(req.query.limit, 10) || 10); // cap at 50
        const skip = (page - 1) * limit;

        // Build optional filters
        const filter = { userId };
        if (req.query.topic) {
            filter.topic = { $regex: req.query.topic.trim(), $options: "i" };
        }
        if (req.query.marks) {
            const m = parseInt(req.query.marks, 10);
            if (!isNaN(m)) filter.marks = m;
        }

        const sortOrder = req.query.sort === "oldest" ? 1 : -1; // default: newest

        const [attempts, total] = await Promise.all([
            ExamAttempt.find(filter)
                .sort({ createdAt: sortOrder })
                .skip(skip)
                .limit(limit)
                .select("question topic marks wordCount mode formatValidated createdAt") // lean projection — no `structuredAnswer`
                .lean(),
            ExamAttempt.countDocuments(filter),
        ]);

        res.status(200).json({
            success: true,
            data: attempts,
            pagination: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
                hasMore: skip + attempts.length < total,
            },
        });
    } catch (err) {
        console.error("[getHistory]", err);
        res.status(500).json({ success: false, message: "Failed to fetch history." });
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/exam/attempt/:id
// Returns a single exam attempt (only for the owning user).
// ─────────────────────────────────────────────────────────────────────────────
const getOne = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = safeUserId(req);

        if (!isValidObjectId(id)) {
            return res.status(400).json({ success: false, message: "Invalid attempt ID." });
        }

        const attempt = await ExamAttempt.findById(id).lean();

        if (!attempt) {
            return res.status(404).json({ success: false, message: "Attempt not found." });
        }

        // Ownership check — prevent accessing other users' data
        if (attempt.userId.toString() !== userId.toString()) {
            return res.status(403).json({ success: false, message: "Access denied." });
        }

        res.status(200).json({ success: true, data: attempt });
    } catch (err) {
        console.error("[getOne]", err);
        res.status(500).json({ success: false, message: "Failed to fetch attempt." });
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// DELETE /api/exam/attempt/:id
// Deletes a single exam attempt (only for the owning user).
// ─────────────────────────────────────────────────────────────────────────────
const deleteAttempt = async (req, res) => {
    try {
        const { id } = req.params;
        const userId = safeUserId(req);

        if (!isValidObjectId(id)) {
            return res.status(400).json({ success: false, message: "Invalid attempt ID." });
        }

        const attempt = await ExamAttempt.findOne({ _id: id, userId });

        if (!attempt) {
            return res.status(404).json({
                success: false,
                message: "Attempt not found or you do not have permission to delete it.",
            });
        }

        await attempt.deleteOne();

        res.status(200).json({ success: true, message: "Attempt deleted." });
    } catch (err) {
        console.error("[deleteAttempt]", err);
        res.status(500).json({ success: false, message: "Failed to delete attempt." });
    }
};

module.exports = { getHistory, getOne, deleteAttempt };
