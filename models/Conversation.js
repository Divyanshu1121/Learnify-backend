const mongoose = require("mongoose");

const MAX_MESSAGES = 200;

const messageSchema = new mongoose.Schema(
    {
        role: {
            type: String,
            enum: ["user", "assistant"],
            required: true,
        },
        content: {
            type: String,
            required: true,
        },
        timestamp: {
            type: Date,
            default: Date.now,
        },
    },
    { _id: false } // no separate _id for each message subdoc
);

const conversationSchema = new mongoose.Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            required: true,
            index: true,
        },
        title: {
            type: String,
            default: "New Conversation",
            maxlength: 100,
        },
        topic: {
            type: String,
            default: "",
            maxlength: 200,
        },
        mode: {
            type: String,
            enum: ["concept", "quiz", "coding", "revision", "document"],
            default: "concept",
        },
        messages: {
            type: [messageSchema],
            default: [],
            validate: {
                validator: function (msgs) {
                    return msgs.length <= MAX_MESSAGES;
                },
                message: `A conversation cannot exceed ${MAX_MESSAGES} messages.`,
            },
        },
    },
    {
        timestamps: true, // adds createdAt and updatedAt automatically
    }
);

// Compound index for fast per-user history queries sorted by last update
conversationSchema.index({ user: 1, updatedAt: -1 });

/**
 * Enforce message cap: if messages exceed MAX_MESSAGES, trim from the front.
 * Called before every save to prevent unbounded growth.
 */
conversationSchema.pre("save", function (next) {
    if (this.messages.length > MAX_MESSAGES) {
        this.messages = this.messages.slice(this.messages.length - MAX_MESSAGES);
    }
    next();
});

module.exports = mongoose.model("Conversation", conversationSchema);
