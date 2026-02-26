/**
 * progressRoutes.js
 * ──────────────────────────────────────────────────────────────────
 * IMPORTANT: /dashboard must be declared BEFORE /:topic
 * to prevent Express from matching "dashboard" as a topic param.
 * ──────────────────────────────────────────────────────────────────
 */

"use strict";

const express = require("express");
const router = express.Router();
const protect = require("../middleware/auth");
const {
    updateQuestion,
    updateQuiz,
    getDashboard,
    getTopicProgress,
} = require("../controllers/progressController");

router.post("/update-question", protect, updateQuestion);
router.post("/update-quiz", protect, updateQuiz);
router.get("/dashboard", protect, getDashboard);
router.get("/:topic", protect, getTopicProgress);

module.exports = router;
