"use strict";

const express = require("express");
const router = express.Router();
const protect = require("../middleware/auth");
const examAnswerController = require("../controllers/examAnswer.controller");
const examHistoryController = require("../controllers/examHistory.controller");

// ── Answer Generation ──────────────────────────────────────────────────────
router.post("/generate-answer", protect, examAnswerController.generateAnswer);
router.post("/convert-flashcard", protect, examAnswerController.convertToFlashcard);
router.post("/generate-summary", protect, examAnswerController.generateSummary);
router.post("/evaluate-answer", protect, examAnswerController.evaluateAnswer);

// ── Exam History ───────────────────────────────────────────────────────────
// GET  /api/exam/history                → paginated list (newest first)
router.get("/history", protect, examHistoryController.getHistory);

// GET  /api/exam/attempt/:id            → single attempt (ownership validated)
router.get("/attempt/:id", protect, examHistoryController.getOne);

// DELETE /api/exam/attempt/:id          → delete a history entry
router.delete("/attempt/:id", protect, examHistoryController.deleteAttempt);

module.exports = router;
