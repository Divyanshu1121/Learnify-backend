"use strict";

const express = require("express");
const router = express.Router();
const protect = require("../middleware/auth");
const examAnswerController = require("../controllers/examAnswer.controller");

// Route: POST /api/exam/generate-answer
// Description: Generate a structured academic answer based on marks
// Access: Private
router.post("/generate-answer", protect, examAnswerController.generateAnswer);

module.exports = router;
