"use strict";

const express = require("express");
const router = express.Router();
const protect = require("../middleware/auth");
const { queryDocument } = require("../controllers/ragController");

// POST /api/rag/query  — ask a question about a specific document
router.post("/query", protect, queryDocument);

module.exports = router;
