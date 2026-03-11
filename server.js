require("dotenv").config({ path: __dirname + "/.env" });
console.log("GROQ KEY EXISTS:", !!process.env.GROQ_API_KEY);

const express = require("express");
const dotenv = require("dotenv");
const cors = require("cors");
const connectDB = require("./config/db");
const errorHandle = require("./middleware/errorHandle");
const authRoutes = require("./routes/authRoutes");
const documentRoutes = require("./routes/documentRoutes");
const aiRoutes = require("./routes/aiRoutes");
const userRoutes = require("./routes/userRoutes");
const flashcardRoutes = require("./routes/flashcardRoutes");
const summaryRoutes = require("./routes/summaryRoutes");
const quizRoutes = require("./routes/quizRoutes");
const dashboardRoutes = require("./routes/dashboardRoutes");
const chatRoutes = require("./routes/chatRoutes");
const path = require("path");
dotenv.config();

const app = express();
app.use(cors({
    origin: [
        "http://localhost:3000",
        "http://localhost:5173",
        "http://localhost:5174",
        "https://ai-learning-assistant-frontend-three.vercel.app",
        "https://thesolax.shop",
        "https://www.thesolax.shop"
    ],
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"]
}));

// Webhook route will be handled in standard routes now, or we can use specific middleware there.

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api/auth", authRoutes);
app.use("/api/documents", documentRoutes);
app.use("/api/ai", aiRoutes);
app.use("/api/user", userRoutes);
app.use("/api/flashcards", flashcardRoutes);
app.use("/api/summary", summaryRoutes);
app.use("/api/quizzes", quizRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/payment", require("./routes/paymentRoutes"));
app.use("/api/search", require("./routes/searchRoutes"));
app.use("/api/chat", chatRoutes);
app.use("/api/progress", require("./routes/progressRoutes"));
app.use("/api/rag", require("./routes/ragRoutes"));
app.use("/api/roadmap", require("./routes/roadmapRoutes"));
app.use("/api/exam", require("./routes/examRoutes"));
app.use("/uploads", express.static(path.join(__dirname, "uploads")));

app.get("/", (req, res) => {
    res.send("AI Learning Assistant API running...");
});


app.use(errorHandle);

const PORT = process.env.PORT;

connectDB();

app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
