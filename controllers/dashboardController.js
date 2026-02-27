const Document = require("../models/Document");
const Quiz = require("../models/Quiz");
const Flashcard = require("../models/Flashcard");
const ChatHistory = require("../models/ChatHistory");
const ExamAttempt = require("../models/ExamAttempt");

exports.getDashboardStats = async (req, res, next) => {
    try {
        const userId = req.user._id;

        const [docCount, quizCount, flashcardCount, chatCount, examCount] = await Promise.all([
            Document.countDocuments({ user: userId }),
            Quiz.countDocuments({ user: userId }),
            Flashcard.countDocuments({ userId }),
            ChatHistory.countDocuments({ user: userId }),
            ExamAttempt.countDocuments({ userId })
        ]);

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

        res.json({
            stats: {
                documents: docCount,
                quizzes: quizCount,
                flashcards: flashcardCount,
                chats: chatCount,
                examAttempts: examCount
            },
            activities
        });

    } catch (error) {
        next(error);
    }
};
