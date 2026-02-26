/**
 * documentController.js
 * ─────────────────────────────────────────────────────────────────
 * Handles PDF upload, listing, retrieval, and deletion.
 * Triggers background RAG processing after successful upload.
 * ─────────────────────────────────────────────────────────────────
 */

"use strict";

const Document = require("../models/Document");
const DocumentChunk = require("../models/DocumentChunk");
const fs = require("fs");
const path = require("path");
const { processDocument } = require("../services/ragService");

const getRandomGradient = () => {
    const gradients = [
        "bg-gradient-to-br from-indigo-500 to-purple-600",
        "bg-gradient-to-br from-blue-500 to-cyan-400",
        "bg-gradient-to-br from-emerald-400 to-cyan-500",
        "bg-gradient-to-br from-rose-500 to-pink-600",
        "bg-gradient-to-br from-amber-400 to-orange-500",
        "bg-gradient-to-br from-fuchsia-500 to-purple-600",
        "bg-gradient-to-br from-sky-400 to-blue-500",
    ];
    return gradients[Math.floor(Math.random() * gradients.length)];
};

// ══════════════════════════════════════════════════════════════════
// POST /api/documents/
// ══════════════════════════════════════════════════════════════════
exports.uploadDocument = async (req, res, next) => {
    try {
        const { checkLimit, incrementUsage } = require("../services/subscriptionService");

        if (!req.file) {
            res.status(400);
            throw new Error("No File Uploaded");
        }

        try {
            checkLimit(req.user, "documents");
        } catch (e) {
            res.status(403);
            throw e;
        }

        const doc = await Document.create({
            user: req.user._id.toString(),
            title: req.body.title || req.file.originalname,
            filename: req.file.filename,
            filepath: `uploads/${req.file.filename}`,
            filesize: req.file.size,
            thumbnail: getRandomGradient(),
            ragStatus: "pending",
        });

        await incrementUsage(req.user, "documents");

        // ── Trigger RAG processing in the background ──────────────
        // Read the uploaded file into a buffer, then kick off processing.
        // This is fire-and-forget: the upload response is sent immediately.
        // ragStatus transitions: pending → processing → ready | failed
        const absoluteFilePath = path.join(__dirname, "..", doc.filepath);
        fs.readFile(absoluteFilePath, (err, buffer) => {
            if (err) {
                console.error("[documentController] Failed to read file for RAG:", err.message);
                Document.findByIdAndUpdate(doc._id, { ragStatus: "failed" }).catch(() => { });
                return;
            }
            // processDocument handles its own errors and status updates
            processDocument(doc._id, req.user._id, buffer);
        });

        res.status(201).json(doc);
    } catch (error) {
        next(error);
    }
};

// ══════════════════════════════════════════════════════════════════
// GET /api/documents/
// ══════════════════════════════════════════════════════════════════
exports.getDocuments = async (req, res, next) => {
    try {
        const docs = await Document.find({ user: req.user._id }).sort({
            createdAt: -1,
        });
        res.json(docs);
    } catch (error) {
        next(error);
    }
};

// ══════════════════════════════════════════════════════════════════
// GET /api/documents/:id
// ══════════════════════════════════════════════════════════════════
exports.getDocumentsById = async (req, res, next) => {
    try {
        const doc = await Document.findOne({
            _id: req.params.id,
            user: req.user._id,
        });

        if (!doc) {
            res.status(404);
            throw new Error("Document not found");
        }

        res.json(doc);
    } catch (error) {
        next(error);
    }
};

// ══════════════════════════════════════════════════════════════════
// DELETE /api/documents/:id
// ══════════════════════════════════════════════════════════════════
exports.deleteDocument = async (req, res, next) => {
    try {
        const doc = await Document.findOne({
            _id: req.params.id,
            user: req.user._id,
        });

        if (!doc) {
            res.status(404);
            throw new Error("Document not found");
        }

        const absoluteFilePath = path.join(__dirname, "..", doc.filepath);
        if (fs.existsSync(absoluteFilePath)) {
            fs.unlinkSync(absoluteFilePath);
        } else {
            console.warn("File not found on disk:", absoluteFilePath);
        }

        // ── Cascade delete all embeddings for this document ───────
        await DocumentChunk.deleteMany({ documentId: doc._id });

        await doc.deleteOne();

        res.json({ message: "Document deleted successfully" });
    } catch (error) {
        next(error);
    }
};