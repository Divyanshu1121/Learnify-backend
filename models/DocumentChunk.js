/**
 * DocumentChunk.js
 * ─────────────────────────────────────────────────────────────────
 * Stores individual text chunks of a processed PDF along with their
 * embedding vectors. One document → many DocumentChunk records.
 *
 * Compound index { documentId, chunkIndex } supports:
 *   - Fast ordered retrieval of all chunks for a document
 *   - Sorted display (chunkIndex ordering)
 * ─────────────────────────────────────────────────────────────────
 */

"use strict";

const mongoose = require("mongoose");

const documentChunkSchema = new mongoose.Schema(
    {
        userId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            index: true,
        },
        documentId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "Document",
            required: true,
        },
        chunkIndex: {
            type: Number,
            required: true,
            min: 0,
        },
        pageNumber: {
            type: Number,
            default: null, // null when page info is not available
        },
        chunkText: {
            type: String,
            required: true,
        },
        /**
         * OpenAI text-embedding-3-small produces 1536-dimensional vectors.
         * Stored as a plain JS number array. Each float is ~8 bytes,
         * so one chunk ≈ 12KB embedding. Fine for MongoDB's 16MB doc limit
         * as long as chunks are stored as separate documents (they are).
         */
        embedding: {
            type: [Number],
            required: true,
            select: false, // exclude from default queries to save bandwidth
        },
    },
    {
        timestamps: { createdAt: true, updatedAt: false }, // immutable after creation
    }
);

// ── Indexes ──────────────────────────────────────────────────────
// Primary access pattern: fetch all chunks for a document, ordered
documentChunkSchema.index({ documentId: 1, chunkIndex: 1 });

module.exports = mongoose.model("DocumentChunk", documentChunkSchema);
