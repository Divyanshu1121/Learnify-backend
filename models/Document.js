const mongoose = require("mongoose");

const documentSchema = new mongoose.Schema(
    {
        user: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "user",
            required: true,
        },
        title: {
            type: String,
            required: true,
        },
        filename: {
            type: String,
            required: true,
        },
        filepath: {
            type: String,
            required: true,
        },
        filesize: {
            type: Number,
            required: true,
        },
        summary: {
            type: String,
            default: "",
        },
        thumbnail: {
            type: String,
            default: "bg-gradient-to-br from-blue-500 to-indigo-600",
        },
        // Tracks background embedding pipeline state
        ragStatus: {
            type: String,
            enum: ["pending", "processing", "ready", "failed"],
            default: "pending",
        },
    },
    { timestamps: true }
);

module.exports = mongoose.model("Document", documentSchema);