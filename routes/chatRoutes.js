const express = require("express");
const router = express.Router();
const protect = require("../middleware/auth");
const {
    sendMessage,
    getHistory,
    getConversation,
    deleteConversation,
} = require("../controllers/chatController");

router.post("/", protect, sendMessage);
router.get("/history", protect, getHistory);
router.get("/:conversationId", protect, getConversation);
router.delete("/:conversationId", protect, deleteConversation);

module.exports = router;
