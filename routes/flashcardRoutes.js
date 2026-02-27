"use strict";
/**
 * flashcardRoutes.js — Unified Intelligent Flashcard Engine
 *
 * Intelligent API  (new)
 * ─────────────────────────────────────────
 *   POST   /api/flashcards/create       Create manual flashcard
 *   POST   /api/flashcards/convert      Convert Q&A to flashcard via AI
 *   POST   /api/flashcards/review       Submit review result (SRS tick)
 *   GET    /api/flashcards              List cards (?filter=due|weak|all &topic= &limit=)
 *   GET    /api/flashcards/dashboard    Stats widget data
 *   DELETE /api/flashcards/:id          Delete a specific card
 *
 * Legacy document API  (backward compatible)
 * ─────────────────────────────────────────
 *   POST   /api/flashcards/generate/:documentId
 *   GET    /api/flashcards/doc/:documentId
 *   DELETE /api/flashcards/clear/:documentId
 */

const express = require("express");
const protect = require("../middleware/auth");
const ctrl = require("../controllers/flashcardController");

const router = express.Router();

// ── Intelligent API ────────────────────────────────────────────────
// IMPORTANT: specific named routes MUST come before /:id wildcard
router.get("/dashboard", protect, ctrl.flashcardDashboard);

router.post("/create", protect, ctrl.createFlashcard);
router.post("/convert", protect, ctrl.convertToFlashcard);
router.post("/review", protect, ctrl.reviewFlashcard);

router.get("/", protect, ctrl.listFlashcards);
router.delete("/:id", protect, ctrl.deleteFlashcard);

// ── Legacy document-flashcard API ─────────────────────────────────
// Kept for backward compatibility with existing frontend document flow
router.post("/generate/:documentId", protect, ctrl.generateFlashcards);
router.get("/doc/:documentId", protect, ctrl.getFlashcardsByDocument);
router.delete("/clear/:documentId", protect, ctrl.clearFlashcards);

module.exports = router;