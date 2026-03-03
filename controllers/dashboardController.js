const Document = require("../models/Document");
const Quiz = require("../models/Quiz");
const Flashcard = require("../models/Flashcard");
const ChatHistory = require("../models/ChatHistory");
const ExamAttempt = require("../models/ExamAttempt");
const UserProgress = require("../models/UserProgress");
const Roadmap = require("../models/Roadmap");

exports.getDashboardStats = async (req, res, next) => {
    try {
        const userId = req.user._id;

        const [
            docCount,
            quizCount,
            flashcardCount,
            chatCount,
            examCount,
            userProgress,
            activeRoadmap,
            dueFlashcardsCount,
            incompleteQuizzesCount,
            quizPerformance
        ] = await Promise.all([
            Document.countDocuments({ user: userId }),
            Quiz.countDocuments({ user: userId }),
            Flashcard.countDocuments({ userId }),
            ChatHistory.countDocuments({ user: userId }),
            ExamAttempt.countDocuments({ userId }),
            UserProgress.find({ userId }).sort({ masteryScore: 1 }), // Get all for alerts/readiness
            Roadmap.findOne({ userId, status: "active" }),
            Flashcard.countDocuments({ userId, nextReviewDate: { $lte: new Date() } }),
            Quiz.countDocuments({ user: userId, score: null }),
            Quiz.find({ user: userId, score: { $ne: null } })
                .sort({ createdAt: -1 })
                .limit(7)
                .select("score createdAt")
        ]);

        // Calculate average readiness (mastery score)
        const totalMastery = userProgress.reduce((acc, curr) => acc + curr.masteryScore, 0);
        const readiness = userProgress.length > 0 ? Math.round(totalMastery / userProgress.length) : 0;

        // Extract weak areas for alerts
        const alerts = [];
        userProgress.forEach(up => {
            if (up.masteryScore < 50) {
                alerts.push({
                    id: `weak-${up._id}`,
                    topic: up.topic,
                    score: up.masteryScore,
                    message: `AI detected struggle in ${up.topic}. Recommendation: Dedicated Revision.`
                });
            }
        });

        // Current phase from roadmap
        let roadmapData = {
            currentPhase: "No Active Roadmap",
            progress: 0,
            totalPhases: 0
        };

        if (activeRoadmap) {
            const currentPhaseObj = activeRoadmap.phases.find(p => !p.completed) || activeRoadmap.phases[activeRoadmap.phases.length - 1];
            roadmapData = {
                currentPhase: currentPhaseObj ? currentPhaseObj.title : "Completed",
                progress: activeRoadmap.progressPct,
                totalPhases: activeRoadmap.phases.length
            };
        }

        // Performance trend chart
        const performanceTrend = quizPerformance
            .map(q => ({
                date: q.createdAt.toISOString().split('T')[0],
                score: q.score
            }))
            .reverse();

        // Calculate growth (compare latest score to average of previous scores)
        let growth = 0;
        if (quizPerformance.length > 1) {
            const currentScore = quizPerformance[0].score;
            const previousScores = quizPerformance.slice(1);
            const avgPrevious = previousScores.reduce((acc, curr) => acc + curr.score, 0) / previousScores.length;
            growth = avgPrevious !== 0 ? Math.round(((currentScore - avgPrevious) / avgPrevious) * 100) : 0;
        }

        const recentDocs = await Document.find({ user: userId })
            .sort({ createdAt: -1 })
            .limit(3)
            .select("filename title createdAt thumbnail");

        const recentQuizzes = await Quiz.find({ user: userId })
            .sort({ createdAt: -1 })
            .limit(3)
            .populate("document", "filename title thumbnail")
            .select("score createdAt document");

        const recentFlashcards = await Flashcard.find({ userId })
            .sort({ createdAt: -1 })
            .limit(3)
            .populate("sourceReferenceId", "filename title thumbnail")
            .select("createdAt sourceReferenceId topic");

        const recentExamAttempts = await ExamAttempt.find({ userId })
            .sort({ createdAt: -1 })
            .limit(3)
            .select("createdAt question topic marks mode");

        let activities = [];

        recentDocs.forEach(doc => {
            activities.push({
                type: "document",
                text: `Uploaded document "${doc.title || doc.filename}"`,
                date: doc.createdAt,
                thumbnail: doc.thumbnail,
                id: doc._id
            });
        });

        recentQuizzes.forEach(quiz => {
            const docName = quiz.document ? (quiz.document.title || quiz.document.filename) : "a document";
            const thumbnail = quiz.document ? quiz.document.thumbnail : null;
            const action = quiz.score != null ? "Completed quiz for" : "Generated quiz for";
            activities.push({
                type: "quiz",
                text: `${action} "${docName}"`,
                date: quiz.createdAt,
                thumbnail,
                id: quiz._id
            });
        });

        recentFlashcards.forEach(fc => {
            const docName = fc.sourceReferenceId ? (fc.sourceReferenceId.title || fc.sourceReferenceId.filename) : (fc.topic || "a document");
            const thumbnail = fc.sourceReferenceId ? fc.sourceReferenceId.thumbnail : null;
            activities.push({
                type: "flashcard",
                text: `Generated flashcards from "${docName}"`,
                date: fc.createdAt,
                thumbnail,
                id: fc.sourceReferenceId ? fc.sourceReferenceId._id : fc._id
            });
        });

        recentExamAttempts.forEach(attempt => {
            const preview = attempt.topic ? attempt.topic : (attempt.question ? attempt.question.substring(0, 30) + '...' : 'Question');
            activities.push({
                type: "exam",
                text: `Practiced ${attempt.marks}-mark exam answer: "${preview}"`,
                date: attempt.createdAt,
                thumbnail: null,
                id: attempt._id
            });
        });

        activities.sort((a, b) => new Date(b.date) - new Date(a.date));
        activities = activities.slice(0, 5);

        // Velocity Stats (Mocking these for now as we don't track all of them explicitly yet in a simple way)
        // In a real app, these would come from an aggregation of session data
        const streak = 12; // Example
        const focusHours = 4.8; // Example

        res.json({
            readiness,
            roadmap: roadmapData,
            alerts: alerts.slice(0, 3),
            dueItems: {
                flashcards: dueFlashcardsCount,
                quizzes: incompleteQuizzesCount
            },
            performanceTrend,
            performanceGrowth: growth,
            stats: {
                documents: docCount,
                quizzes: quizCount,
                flashcards: flashcardCount,
                chats: chatCount,
                examAttempts: examCount,
                streak,
                focusHours,
                avgScore: readiness
            },
            activities
        });

    } catch (error) {
        next(error);
    }
};
