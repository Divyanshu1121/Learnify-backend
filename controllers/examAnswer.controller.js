"use strict";

const examAnswerService = require("../services/examAnswer.service");
const progressService = require("../services/progressService");
const Flashcard = require("../models/Flashcard");
const ExamAttempt = require("../models/ExamAttempt");
const { checkLimit, incrementUsage } = require("../services/subscriptionService");

const generateAnswer = async (req, res, next) => {
    try {
        const { question, marks, topic, isExamMode = true } = req.body;

        // 1. Basic validation
        if (!question || !topic) {
            return res.status(400).json({
                success: false,
                message: "question and topic are required fields.",
            });
        }

        let numericMarks = parseInt(marks, 10);
        if (isExamMode) {
            if (isNaN(numericMarks) || numericMarks < 1 || numericMarks > 15) {
                return res.status(400).json({
                    success: false,
                    message: "marks must be a valid number between 1 and 15 for exam mode.",
                });
            }
            // Check daily limit for exam prep
            try {
                checkLimit(req.user, 'examPrep');
            } catch (e) {
                return res.status(403).json({ success: false, message: e.message });
            }
        }

        // 2. Generate structured answer via AI Service
        const result = await examAnswerService.generateExamAnswer({
            question,
            marks: numericMarks,
            topic,
            isExamMode
        });

        // Extract userId here so it's in scope for both the DB save and progress tracking
        const userId = req.user?.id || req.user?._id;

        // 3. Save attempt to database (non-blocking on error)
        let attemptId = null;
        try {
            const attempt = await ExamAttempt.create({
                userId,
                question,
                topic,
                marks: numericMarks,
                structuredAnswer: result.structuredAnswer,
                wordCount: result.wordCount,
                mode: result.mode,
                formatValidated: result.formatValidated,
            });
            attemptId = attempt._id.toString();
            // Increment usage
            if (isExamMode) {
                await incrementUsage(req.user, 'examPrep');
            }
        } catch (saveErr) {
            // Don't fail the request if DB save fails — log and continue
            console.error("[generateAnswer] Failed to save attempt:", saveErr.message);
        }

        // 4. Asynchronously track the attempt in the progress engine
        // Don't await this so the response is fast.
        if (userId) {
            progressService.trackExamAnswer({
                userId,
                topic,
                marksAttempted: numericMarks
            }).catch(err => {
                console.error("Failed to track Exam Progress:", err.message);
            });
        }

        // 5. Send response
        res.status(200).json({
            success: true,
            attemptId,
            structuredAnswer: result.structuredAnswer,
            wordCount: result.wordCount,
            formatValidated: result.formatValidated,
            mode: result.mode
        });

    } catch (error) {
        console.error("Error in generateAnswer controller:", error);
        res.status(500).json({
            success: false,
            message: error.message || "Failed to generate academic answer.",
        });
    }
};

const convertToFlashcard = async (req, res, next) => {
    try {
        const { answerText, topic, sourceReferenceId } = req.body;
        const userId = req.user?.id || req.user?._id;

        if (!answerText || !topic) {
            return res.status(400).json({ success: false, message: "answerText and topic are required." });
        }

        try {
            checkLimit(req.user, 'flashcards');
        } catch (e) {
            return res.status(403).json({ success: false, message: e.message });
        }

        const generatedCards = await examAnswerService.generateFlashcardsFromAnswer(answerText, topic);

        if (!generatedCards || generatedCards.length === 0) {
            return res.status(400).json({ success: false, message: "Could not extract flashcards from this text." });
        }

        // Insert into database, handling duplicates gracefully
        let addedCount = 0;
        for (const card of generatedCards) {
            try {
                await Flashcard.create({
                    userId,
                    topic: topic.toLowerCase(),
                    front: card.front,
                    back: card.back,
                    sourceType: 'exam-answer',
                    sourceReferenceId: sourceReferenceId || null
                });
                addedCount++;
            } catch (err) {
                // If it's a duplicate key error (code 11000), ignore it and continue
                if (err.code !== 11000) {
                    console.error("Error creating flashcard:", err);
                }
            }
        }

        await incrementUsage(req.user, 'flashcards');

        res.status(200).json({
            success: true,
            message: `Successfully created ${addedCount} flashcards.`,
            addedCount,
            totalGenerated: generatedCards.length
        });
    } catch (error) {
        console.error("Error in convertToFlashcard:", error);
        res.status(500).json({ success: false, message: "Failed to convert to flashcards." });
    }
};

const generateSummary = async (req, res, next) => {
    try {
        const { answerText } = req.body;

        if (!answerText) {
            return res.status(400).json({ success: false, message: "answerText is required." });
        }

        try {
            checkLimit(req.user, 'summaries');
        } catch (e) {
            return res.status(403).json({ success: false, message: e.message });
        }

        const summaryText = await examAnswerService.generateTwoMarkSummary(answerText);

        await incrementUsage(req.user, 'summaries');

        res.status(200).json({
            success: true,
            summary: summaryText
        });
    } catch (error) {
        console.error("Error in generateSummary:", error);
        res.status(500).json({ success: false, message: "Failed to generate 2-mark summary." });
    }
};

const evaluateAnswer = async (req, res, next) => {
    try {
        const { studentAnswer, modelAnswerText, marks } = req.body;

        if (!studentAnswer || !modelAnswerText || marks === undefined) {
            return res.status(400).json({ success: false, message: "studentAnswer, modelAnswerText, and marks are required." });
        }

        const evaluation = await examAnswerService.evaluateStudentAnswer(studentAnswer, modelAnswerText, marks);

        res.status(200).json({
            success: true,
            evaluation
        });
    } catch (error) {
        console.error("Error in evaluateAnswer:", error);
        res.status(500).json({ success: false, message: "Failed to evaluate answer." });
    }
};

module.exports = {
    generateAnswer,
    convertToFlashcard,
    generateSummary,
    evaluateAnswer
};
