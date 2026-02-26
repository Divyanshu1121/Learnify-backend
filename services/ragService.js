/**
 * ragService.js
 * ─────────────────────────────────────────────────────────────────
 * Core RAG pipeline for Learnify.
 *
 * Exports:
 *   processDocument(documentId, userId, pdfBuffer)
 *     → Extracts text, chunks, embeds, stores in MongoDB.
 *
 *   retrieveRelevantChunks(documentId, userId, question, topK=5)
 *     → Embeds question, cosine-ranks stored chunks, returns top-K.
 *
 *   buildRagPrompt(question, chunks)
 *     → Builds grounded system + user prompt with injection sanitisation.
 * ─────────────────────────────────────────────────────────────────
 */

"use strict";

const pdfParse = require("pdf-parse");
const Document = require("../models/Document");
const DocumentChunk = require("../models/DocumentChunk");
const { batchEmbeddings, getEmbedding, cosineSimilarity } = require("./embeddingService");

// ── Chunking constants ────────────────────────────────────────────
const CHUNK_SIZE = 800;  // approximate tokens (chars / 4)
const CHUNK_OVERLAP = 100;  // overlap in tokens
const MAX_TOP_K = 5;    // upper bound on retrieved chunks

// ── Prompt injection patterns to strip from chunk text ────────────
// Prevents malicious PDF content from hijacking the LLM.
const INJECTION_PATTERNS = [
    /ignore\s+(all\s+)?previous\s+instructions?/gi,
    /you\s+are\s+now\s+/gi,
    /disregard\s+(the\s+)?above/gi,
    /system\s*:\s*/gi,
    /assistant\s*:\s*/gi,
];

// ════════════════════════════════════════════════════════════════
// TEXT CLEANING
// ════════════════════════════════════════════════════════════════

/**
 * Cleans raw PDF text:
 * - Collapses multiple blank lines to a single blank line
 * - Removes standalone page numbers (e.g. "- 42 -" or just "42" on its own line)
 * - Normalises Unicode whitespace
 *
 * @param {string} raw
 * @returns {string}
 */
const cleanText = (raw) => {
    return raw
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n")
        // Remove standalone page numbers
        .replace(/^\s*[-–—]?\s*\d{1,4}\s*[-–—]?\s*$/gm, "")
        // Collapse 3+ blank lines into 2
        .replace(/\n{3,}/g, "\n\n")
        // Strip leading/trailing whitespace
        .trim();
};

// ════════════════════════════════════════════════════════════════
// SENTENCE-AWARE CHUNKER
// ════════════════════════════════════════════════════════════════

/**
 * Splits a long text into overlapping chunks.
 *
 * Strategy (sentence-aware):
 *   1. Split on sentence boundaries (period, ?, ! followed by whitespace or \n).
 *   2. Accumulate sentences until a chunk reaches CHUNK_SIZE chars.
 *   3. The next chunk starts CHUNK_OVERLAP chars before the current end
 *      so context is preserved across chunk boundaries.
 *
 * @param {string} text
 * @param {number} chunkSize    - target chunk length in chars (≈ tokens × 4)
 * @param {number} overlap      - overlap in chars
 * @returns {string[]}
 */
const chunkDocument = (text, chunkSize = CHUNK_SIZE * 4, overlap = CHUNK_OVERLAP * 4) => {
    // Split into sentences (keep delimiter with prev sentence)
    const sentences = text.match(/[^.!?\n]+[.!?\n]+/g) || [text];

    const chunks = [];
    let current = "";

    for (const sentence of sentences) {
        if ((current + sentence).length > chunkSize && current.length > 0) {
            chunks.push(current.trim());
            // Start next chunk with the overlapping tail of the previous one
            current = current.slice(Math.max(0, current.length - overlap)) + sentence;
        } else {
            current += sentence;
        }
    }

    // Push any remaining text
    if (current.trim().length > 0) {
        chunks.push(current.trim());
    }

    return chunks.filter((c) => c.length > 20); // drop near-empty chunks
};

// ════════════════════════════════════════════════════════════════
// PROCESS DOCUMENT  (upload-time pipeline)
// ════════════════════════════════════════════════════════════════

/**
 * Full RAG processing pipeline for a freshly uploaded PDF.
 *
 * Steps:
 *   1. Parse PDF buffer → raw text
 *   2. Clean text
 *   3. Chunk with overlap
 *   4. Generate embeddings in batches (OpenAI)
 *   5. Delete any stale chunks for this document (idempotent)
 *   6. Bulk-insert new chunks into MongoDB
 *   7. Update Document.ragStatus to "ready" or "failed"
 *
 * This function is meant to run in the background (non-blocking).
 * Do NOT await it in the upload handler; catch errors here.
 *
 * @param {string|ObjectId} documentId
 * @param {string|ObjectId} userId
 * @param {Buffer} pdfBuffer
 */
const processDocument = async (documentId, userId, pdfBuffer) => {
    try {
        // Mark as processing
        await Document.findByIdAndUpdate(documentId, { ragStatus: "processing" });

        // ── 1. Parse PDF ─────────────────────────────────────────
        const pdfData = await pdfParse(pdfBuffer);
        let rawText = pdfData.text;

        if (!rawText || rawText.trim().length === 0) {
            throw new Error("PDF contains no extractable text (may be image-only).");
        }

        // ── 2. Clean text ─────────────────────────────────────────
        const cleaned = cleanText(rawText);

        // ── 3. Chunk ──────────────────────────────────────────────
        const textChunks = chunkDocument(cleaned);

        if (textChunks.length === 0) {
            throw new Error("No usable text chunks could be extracted from this PDF.");
        }

        console.log(`[ragService] Document ${documentId}: ${textChunks.length} chunks created.`);

        // ── 4. Generate embeddings in batch ───────────────────────
        const embeddings = await batchEmbeddings(textChunks);

        // ── 5. Delete stale chunks (idempotent re-processing) ─────
        await DocumentChunk.deleteMany({ documentId });

        // ── 6. Bulk insert ────────────────────────────────────────
        const chunkDocs = textChunks.map((chunkText, chunkIndex) => ({
            userId,
            documentId,
            chunkIndex,
            pageNumber: null, // pdf-parse doesn't provide per-char page info
            chunkText,
            embedding: embeddings[chunkIndex],
        }));

        await DocumentChunk.insertMany(chunkDocs, { ordered: false });

        // ── 7. Mark ready ─────────────────────────────────────────
        await Document.findByIdAndUpdate(documentId, { ragStatus: "ready" });

        console.log(`[ragService] Document ${documentId} RAG processing complete.`);
    } catch (err) {
        console.error(`[ragService] Failed to process document ${documentId}:`, err.message);
        await Document.findByIdAndUpdate(documentId, { ragStatus: "failed" }).catch(() => { });
    }
};

// ════════════════════════════════════════════════════════════════
// RETRIEVE RELEVANT CHUNKS  (query-time)
// ════════════════════════════════════════════════════════════════

/**
 * Embeds the user's question and performs cosine similarity ranking
 * against all stored chunks for a document.
 *
 * Security: validates userId ownership before fetching chunks to
 * prevent cross-user document access.
 *
 * @param {string|ObjectId} documentId
 * @param {string|ObjectId} userId
 * @param {string}          question
 * @param {number}          [topK=5]
 * @returns {Promise<Array<{chunkText, chunkIndex, pageNumber, score}>>}
 */
const retrieveRelevantChunks = async (documentId, userId, question, topK = MAX_TOP_K) => {
    // ── Ownership check ───────────────────────────────────────────
    const doc = await Document.findOne({ _id: documentId, user: userId }).lean();
    if (!doc) {
        throw Object.assign(new Error("Document not found or access denied."), { status: 404 });
    }

    if (doc.ragStatus !== "ready") {
        throw Object.assign(
            new Error(`Document is not ready for querying (status: ${doc.ragStatus}).`),
            { status: 422 }
        );
    }

    // ── Embed the question ────────────────────────────────────────
    const questionEmbedding = await getEmbedding(question);

    // ── Fetch all chunks WITH their embedding vectors ─────────────
    // We must use `.select("+embedding")` because embedding is excluded by default.
    const chunks = await DocumentChunk.find({ documentId })
        .select("+embedding chunkText chunkIndex pageNumber")
        .lean();

    if (chunks.length === 0) {
        throw Object.assign(new Error("No chunks found. The document may still be processing."), { status: 422 });
    }

    // ── Score & sort ──────────────────────────────────────────────
    const scored = chunks.map((chunk) => ({
        chunkText: chunk.chunkText,
        chunkIndex: chunk.chunkIndex,
        pageNumber: chunk.pageNumber,
        score: cosineSimilarity(questionEmbedding, chunk.embedding),
    }));

    scored.sort((a, b) => b.score - a.score);

    return scored.slice(0, Math.min(topK, MAX_TOP_K));
};

// ════════════════════════════════════════════════════════════════
// BUILD RAG PROMPT
// ════════════════════════════════════════════════════════════════

/**
 * Constructs the LLM messages array for a RAG query.
 * Each chunk is sanitised to strip prompt injection attempts.
 *
 * @param {string} question
 * @param {Array<{chunkText:string, chunkIndex:number, pageNumber:number|null}>} chunks
 * @returns {{ systemPrompt:string, userMessage:string }}
 */
const buildRagPrompt = (question, chunks) => {
    // Sanitise each chunk
    const safeChunks = chunks.map((c, i) => {
        let text = c.chunkText;
        for (const pattern of INJECTION_PATTERNS) {
            text = text.replace(pattern, "[REDACTED]");
        }
        const pageHint = c.pageNumber ? ` (page ${c.pageNumber})` : "";
        return `[Chunk ${i + 1}${pageHint}]:\n${text}`;
    });

    const context = safeChunks.join("\n\n---\n\n");

    const systemPrompt = `You are Learnify, an expert AI reading assistant.

STRICT RULES:
1. Answer ONLY using information from the provided document context below.
2. If the answer is not found in the context, respond: "The provided document does not contain information about this topic."
3. Do NOT use external knowledge. Do NOT hallucinate facts.
4. Cite which chunk(s) your answer is based on (e.g., "According to Chunk 2...").
5. Keep your answer clear and structured.

FORMATTING:
- Use headings for complex answers.
- Use bullet points for lists.
- Be concise.

DOCUMENT CONTEXT:
${context}`;

    return { systemPrompt, userMessage: question };
};

// ── Exports ───────────────────────────────────────────────────────
module.exports = {
    processDocument,
    retrieveRelevantChunks,
    buildRagPrompt,
    cleanText,
    chunkDocument,
};
