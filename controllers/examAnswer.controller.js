"use strict";

const examAnswerService = require("../services/examAnswer.service");
const progressService = require("../services/progressService");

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
        }

        // 2. Generate structured answer via AI Service
        const result = await examAnswerService.generateExamAnswer({
            question,
            marks: numericMarks,
            topic,
            isExamMode
        });

        // 3. Asynchronously track the attempt in the progress engine
        // Don't await this so the response is fast.
        const userId = req.user?.id || req.user?._id;
        if (userId) {
            progressService.trackExamAnswer({
                userId,
                topic,
                marksAttempted: numericMarks
            }).catch(err => {
                console.error("Failed to track Exam Progress:", err.message);
            });
        }

        // 4. Send response
        res.status(200).json({
            success: true,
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

module.exports = {
    generateAnswer,
};
