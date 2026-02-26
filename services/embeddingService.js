/**
 * embeddingService.js
 * ─────────────────────────────────────────────────────────────────
 * Wraps OpenAI's text-embedding-3-small API.
 *
 * Exports:
 *   getEmbedding(text)             → number[]
 *   batchEmbeddings(texts)         → number[][]
 *   cosineSimilarity(vecA, vecB)   → number  (–1 to 1)
 * ─────────────────────────────────────────────────────────────────
 */

"use strict";

const { OpenAI } = require("openai");

// ── Constants ────────────────────────────────────────────────────
const EMBEDDING_MODEL = "text-embedding-3-small"; // 1536 dims, cheap & fast
const BATCH_SIZE = 20; // OpenAI allows up to 2048 inputs; 20 is safe

// Lazy-initialise client so module loads even if OPENAI_API_KEY is absent
let _client = null;
const getClient = () => {
    if (!_client) {
        if (!process.env.OPENAI_API_KEY) {
            throw new Error(
                "OPENAI_API_KEY is not set. Add it to your .env file to enable RAG features."
            );
        }
        _client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    }
    return _client;
};

// ════════════════════════════════════════════════════════════════
// getEmbedding
// ════════════════════════════════════════════════════════════════

/**
 * Generates an embedding vector for a single text string.
 *
 * @param {string} text
 * @returns {Promise<number[]>}
 */
const getEmbedding = async (text) => {
    if (!text || typeof text !== "string") {
        throw new Error("getEmbedding: text must be a non-empty string.");
    }

    const client = getClient();
    const response = await client.embeddings.create({
        model: EMBEDDING_MODEL,
        input: text.slice(0, 8191), // model token limit guard
    });

    return response.data[0].embedding;
};

// ════════════════════════════════════════════════════════════════
// batchEmbeddings
// ════════════════════════════════════════════════════════════════

/**
 * Generates embeddings for an array of text strings.
 * Processes in batches of BATCH_SIZE to respect API rate limits.
 *
 * @param {string[]} texts
 * @returns {Promise<number[][]>}
 */
const batchEmbeddings = async (texts) => {
    if (!Array.isArray(texts) || texts.length === 0) {
        throw new Error("batchEmbeddings: texts must be a non-empty array.");
    }

    const client = getClient();
    const results = [];

    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
        const batch = texts.slice(i, i + BATCH_SIZE).map((t) =>
            (t || "").slice(0, 8191)
        );

        const response = await client.embeddings.create({
            model: EMBEDDING_MODEL,
            input: batch,
        });

        // OpenAI returns results in the same order as input
        results.push(...response.data.map((d) => d.embedding));
    }

    return results;
};

// ════════════════════════════════════════════════════════════════
// cosineSimilarity
// ════════════════════════════════════════════════════════════════

/**
 * Computes cosine similarity between two equal-length vectors.
 * Returns a value in [–1, 1]; higher = more similar.
 * In-process — no round-trip needed.
 *
 * @param {number[]} a
 * @param {number[]} b
 * @returns {number}
 */
const cosineSimilarity = (a, b) => {
    if (!a || !b || a.length !== b.length) return 0;

    let dot = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }

    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    return denom === 0 ? 0 : dot / denom;
};

// ── Exports ──────────────────────────────────────────────────────
module.exports = { getEmbedding, batchEmbeddings, cosineSimilarity };
