/**
 * roadmapRoutes.js
 * ──────────────────────────────────────────────────────────────────
 * All routes are protected by the auth middleware.
 * NOTE: /generate must be declared before /:id to avoid Express
 * matching "generate" as an id param.
 * ──────────────────────────────────────────────────────────────────
 */

"use strict";

const express = require("express");
const router = express.Router();
const protect = require("../middleware/auth");
const {
    generate,
    list,
    getOne,
    markPhaseComplete,
    remove,
} = require("../controllers/roadmapController");
const {
    generatePhaseQuiz,
    submitPhaseQuizResult,
} = require("../controllers/quizController");

router.post("/generate", protect, generate);
router.get("/", protect, list);
router.get("/:id", protect, getOne);
router.patch("/:id/phase/:phaseIndex/complete", protect, markPhaseComplete);
router.delete("/:id", protect, remove);

// Phase quiz routes — must come BEFORE /:id to avoid param conflicts
router.post("/:id/phase/:phaseIndex/quiz", protect, generatePhaseQuiz);
router.post("/:id/phase/:phaseIndex/quiz/submit", protect, submitPhaseQuizResult);

module.exports = router;

