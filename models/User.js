const mongoose = require('mongoose')
const crypto = require("crypto");

const userSchema = new mongoose.Schema(
    {
        name: {
            type: String,
            required: true,
            trim: true,
        },
        email: {
            type: String,
            required: true,
            unique: true,
            lowercase: true,
        },
        password: {
            type: String,
            required: false, // Changed from true to false for Google users
            minlength: 6,
        },
        provider: {
            type: String,
            enum: ['local', 'google'],
            default: 'local'
        },
        googleId: {
            type: String,
            unique: true,
            sparse: true // Allows null/undefined values to not conflict
        },
        resetPasswordToken: String,
        resetPasswordExpire: Date,
        streak: {
            type: Number,
            default: 0
        },
        lastLoginDate: {
            type: Date,
            default: null
        },
        plan: {
            type: String,
            enum: ['free', 'pro'],
            default: 'free'
        },
        planExpiry: {
            type: Date,
            default: null
        },
        subscriptionStatus: {
            type: String,
            enum: ['active', 'inactive', 'canceled', 'past_due'],
            default: 'inactive'
        },
        paypalSubscriptionId: {
            type: String,
            default: null
        },
        country: {
            type: String,
            default: 'US'
        },
        subscriptionDate: {
            type: Date,
            default: Date.now
        },
        usage: {
            documentsUploaded: { type: Number, default: 0 },
            summariesGenerated: { type: Number, default: 0 },
            flashcardsGenerated: { type: Number, default: 0 },
            quizzesGenerated: { type: Number, default: 0 },
            examPrepGenerated: { type: Number, default: 0 },
            roadmapsGenerated: { type: Number, default: 0 }
        },
        quizUsage: {
            count: { type: Number, default: 0 },
            limitReachedAt: { type: Date, default: null }
        },
        examUsage: {
            count: { type: Number, default: 0 },
            limitReachedAt: { type: Date, default: null }
        }
    },
    { timestamps: true }
);

userSchema.methods.getResetPasswordToken = function () {
    const resetToken = crypto.randomBytes(20).toString("hex");

    this.resetPasswordToken = crypto
        .createHash("sha-256")
        .update(resetToken)
        .digest("hex")

    this.resetPasswordExpire = Date.now() + 10 * 60 * 1000;

    return resetToken;
};

module.exports = mongoose.model("User", userSchema);