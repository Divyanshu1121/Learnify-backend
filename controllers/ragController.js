/**
 * ragController.js
 * ─────────────────────────────────────────────────────────────────
 * Handles POST /api/rag/query
 * ─────────────────────────────────────────────────────────────────
 */

"use strict";

const Groq = require("groq-sdk");
const { retrieveRelevantChunks, buildRagPrompt } = require("../services/ragService");
const { trackDocumentQuery, extractTopic } = require("../services/progressService");

// ════════════════════════════════════════════════════════════════
// POST /api/rag/query
// Body: { documentId, question }
// ════════════════════════════════════════════════════════════════
exports.queryDocument = async (req, res, next) => {
    try {
        const { documentId, question } = req.body;

        // ── Validate inputs ───────────────────────────────────────
        if (!documentId) {
            res.status(400);
            throw new Error("documentId is required.");
        }
        if (!question || typeof question !== "string" || question.trim() === "") {
            res.status(400);
            throw new Error("question must be a non-empty string.");
        }

        const trimmedQuestion = question.trim().slice(0, 1000); // reasonable max length

        // ── Retrieve relevant chunks ──────────────────────────────
        const topChunks = await retrieveRelevantChunks(
            documentId,
            req.user._id,
            trimmedQuestion,
            5 // topK
        );

        if (topChunks.length === 0) {
            return res.status(200).json({
                answer: "The provided document does not contain information about this topic.",
                sources: [],
            });
        }

        // ── Build grounded prompt ─────────────────────────────────
        const { systemPrompt, userMessage } = buildRagPrompt(trimmedQuestion, topChunks);

        // ── Call LLM ──────────────────────────────────────────────
        if (!process.env.GROQ_API_KEY) {
            throw new Error("GROQ_API_KEY is not configured.");
        }

        const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

        const completion = await groq.chat.completions.create({
            model: "llama-3.1-8b-instant",
            messages: [
                { role: "system", content: systemPrompt },
                { role: "user", content: userMessage },
            ],
            temperature: 0.1,   // low temperature for factual, grounded answers
            max_tokens: 1024,
        });

        const answer =
            completion.choices?.[0]?.message?.content?.trim() ||
            "I was unable to generate a response. Please try again.";

        // ── Return answer + source metadata ───────────────────────
        // Return chunk excerpts (first 200 chars) so the frontend can show sources
        const sources = topChunks.map((c) => ({
            chunkIndex: c.chunkIndex,
            pageNumber: c.pageNumber,
            score: Math.round(c.score * 1000) / 1000,
            excerpt: c.chunkText.slice(0, 200) + (c.chunkText.length > 200 ? "…" : ""),
        }));

        // ── Track document query progress (fire-and-forget) ───────
        // Topic is extracted from the question text.
        // wasHelpful=true on a successful answer (chunks found + LLM responded).
        trackDocumentQuery({
            userId: req.user._id,
            topic: extractTopic(trimmedQuestion),
            wasHelpful: true,
        }).catch((err) =>
            console.error("[ragController] Progress tracking error:", err.message)
        );

        return res.status(200).json({ answer, sources });

    } catch (error) {
        console.error("[ragController.queryDocument]", error.message);
        // Propagate status codes set by ragService
        if (error.status) res.status(error.status);
        next(error);
    }
};
