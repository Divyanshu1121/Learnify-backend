/**
 * chatController.js
 * ─────────────────────────────────────────────────────────────────
 * Handles all /api/chat routes.
 * Uses promptService to build structured, mode-aware LLM prompts.
 * ─────────────────────────────────────────────────────────────────
 */

"use strict";

const Groq = require("groq-sdk");
const Conversation = require("../models/Conversation");
const { buildPrompt, VALID_MODES } = require("../services/promptService");
const { trackQuestion, extractTopic } = require("../services/progressService");

// ══════════════════════════════════════════════════════════════════
// POST /api/chat
// Body: {
//   message        : string   (required)
//   conversationId : string   (optional — omit to start a new thread)
//   topic          : string   (optional — subject label)
//   mode           : string   (optional — "concept"|"quiz"|"coding"|"revision"|"document")
//   options        : object   (optional — { difficulty, language, documentSnippet })
// }
// ══════════════════════════════════════════════════════════════════
exports.sendMessage = async (req, res, next) => {
    try {
        const {
            message,
            conversationId,
            topic,
            mode = "concept",
            options = {},
        } = req.body;

        // ── Validate input ──────────────────────────────────────
        if (!message || typeof message !== "string" || message.trim() === "") {
            res.status(400);
            throw new Error("message is required and must be a non-empty string.");
        }

        if (mode && !VALID_MODES.includes(mode)) {
            res.status(400);
            throw new Error(
                `Invalid mode "${mode}". Allowed: ${VALID_MODES.join(", ")}.`
            );
        }

        const trimmedMessage = message.trim();

        // ── 1. Find or create conversation ──────────────────────
        let conversation;
        let isNew = false;

        if (conversationId) {
            conversation = await Conversation.findOne({
                _id: conversationId,
                user: req.user._id,
            });

            if (!conversation) {
                res.status(404);
                throw new Error("Conversation not found or access denied.");
            }
        } else {
            conversation = new Conversation({
                user: req.user._id,
                topic: topic ? topic.trim() : "",
                mode,
            });
            isNew = true;
        }

        // ── 2. Append the new user message ───────────────────────
        conversation.messages.push({
            role: "user",
            content: trimmedMessage,
            timestamp: new Date(),
        });

        // ── 3. Build context window (messages BEFORE this turn) ──
        // allMessages now includes the just-added user message at the end.
        // We pass everything EXCEPT the last entry as history, so
        // buildPrompt can safely append the current user message itself.
        const historyForContext = conversation.messages.slice(
            0,
            conversation.messages.length - 1
        );

        // ── 4. Build structured prompt via promptService ─────────
        if (!process.env.GROQ_API_KEY) {
            throw new Error("GROQ_API_KEY not configured in environment.");
        }

        // Merge topic from conversation or request into options
        const promptOptions = {
            topic: options.topic || topic || conversation.topic || "",
            difficulty: options.difficulty || "medium",
            language: options.language || "",
            documentSnippet: options.documentSnippet || "",
        };

        const { messages: llmMessages, temperature, maxTokens } = buildPrompt({
            userInput: trimmedMessage,
            mode,
            conversationContext: historyForContext,
            options: promptOptions,
        });

        // ── 5. Call Groq LLM ─────────────────────────────────────
        const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

        const completion = await groq.chat.completions.create({
            model: "llama-3.1-8b-instant",
            messages: llmMessages,
            temperature,
            max_tokens: maxTokens,
        });

        const aiAnswer =
            completion.choices?.[0]?.message?.content?.trim() ||
            "I was unable to generate a response. Please try again.";

        // ── 6. Append AI response ────────────────────────────────
        conversation.messages.push({
            role: "assistant",
            content: aiAnswer,
            timestamp: new Date(),
        });

        // ── 7. Auto-generate title from first user message ────────
        if (isNew || conversation.title === "New Conversation") {
            conversation.title = trimmedMessage.slice(0, 60);
        }

        // ── 8. Save (pre-save hook enforces 200-message cap) ──────
        await conversation.save();

        // ── 9. Track question progress (fire-and-forget) ──────────
        // Topic priority: explicit body topic → options.topic → keyword extraction
        // Falls back to conversation title when extraction yields "general".
        const extracted = topic || options?.topic || extractTopic(trimmedMessage);
        const progressTopic =
            extracted === "general"
                ? (conversation.title || "general").toLowerCase().trim().slice(0, 150)
                : extracted;

        // isFollowUp: true when the conversation already has messages (user is continuing)
        const isFollowUp = !isNew && conversation.messages.length > 2;

        trackQuestion({
            userId: req.user._id,
            topic: progressTopic,
            message: trimmedMessage,
            isFollowUp,
        }).catch(
            (err) => console.error("[chatController] Progress tracking error:", err.message)
        );

        const statusCode = isNew ? 201 : 200;
        return res.status(statusCode).json({
            conversationId: conversation._id,
            title: conversation.title,
            mode,
            answer: aiAnswer,
        });
    } catch (error) {
        console.error("[chatController.sendMessage]", error.message);
        next(error);
    }
};

// ══════════════════════════════════════════════════════════════════
// GET /api/chat/history
// Returns all conversations for the user (messages excluded)
// ══════════════════════════════════════════════════════════════════
exports.getHistory = async (req, res, next) => {
    try {
        const conversations = await Conversation.find(
            { user: req.user._id },
            { messages: 0 }
        )
            .sort({ updatedAt: -1 })
            .lean();

        return res.status(200).json({ conversations });
    } catch (error) {
        console.error("[chatController.getHistory]", error.message);
        next(error);
    }
};

// ══════════════════════════════════════════════════════════════════
// GET /api/chat/:conversationId
// Returns a single full conversation (with all messages)
// ══════════════════════════════════════════════════════════════════
exports.getConversation = async (req, res, next) => {
    try {
        const { conversationId } = req.params;

        const conversation = await Conversation.findOne({
            _id: conversationId,
            user: req.user._id,
        }).lean();

        if (!conversation) {
            res.status(404);
            throw new Error("Conversation not found or access denied.");
        }

        return res.status(200).json({ conversation });
    } catch (error) {
        console.error("[chatController.getConversation]", error.message);
        next(error);
    }
};

// ══════════════════════════════════════════════════════════════════
// DELETE /api/chat/:conversationId
// Hard-deletes a conversation owned by the authenticated user
// ══════════════════════════════════════════════════════════════════
exports.deleteConversation = async (req, res, next) => {
    try {
        const { conversationId } = req.params;

        const conversation = await Conversation.findOneAndDelete({
            _id: conversationId,
            user: req.user._id,
        });

        if (!conversation) {
            res.status(404);
            throw new Error("Conversation not found or access denied.");
        }

        return res
            .status(200)
            .json({ message: "Conversation deleted successfully." });
    } catch (error) {
        console.error("[chatController.deleteConversation]", error.message);
        next(error);
    }
};
