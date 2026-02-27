/**
 * roadmapService.js
 * ──────────────────────────────────────────────────────────────────
 * Learnify — AI Study Roadmap Service
 *
 * Public API:
 *   generateRoadmap({ userId, goal, durationDays })
 *   getUserRoadmaps(userId)
 *   getRoadmapById({ userId, roadmapId })
 *   completePhase({ userId, roadmapId, phaseIndex })
 *   deleteRoadmap({ userId, roadmapId })
 * ──────────────────────────────────────────────────────────────────
 */

"use strict";

const Groq = require("groq-sdk");
const Roadmap = require("../models/Roadmap");
const { trackQuestion, trackQuizResult, extractTopic } = require("./progressService");

// ── Groq client (shared across calls) ─────────────────────────────
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

// ══════════════════════════════════════════════════════════════════
// AI PROMPT BUILDER
// ══════════════════════════════════════════════════════════════════

/**
 * Builds the system + user messages for roadmap generation.
 * The model is instructed to return ONLY a raw JSON array — no
 * markdown fences, no explanation text — so we can parse it directly.
 */
const buildRoadmapMessages = (goal, durationDays) => {
    const numPhases = Math.ceil(durationDays / 7);

    const systemPrompt = `
You are Learnify — an expert AI curriculum designer.
Your ONLY job is to produce a study roadmap as a raw JSON array.

OUTPUT FORMAT — output ONLY this JSON, nothing else:
[
  {
    "weekLabel": "Week 1",
    "title": "Phase Title",
    "topics": ["Topic 1", "Topic 2", "Topic 3"],
    "activities": ["Activity 1", "Activity 2"]
  }
]

RULES:
- Output EXACTLY ${numPhases} phase object(s).
- weekLabel: "Week 1", "Week 2", etc. (if durationDays <= 7, use "Day 1-${durationDays}").
- title: 3–6 word descriptive phase title.
- topics: array of 3–5 specific sub-topics to cover in that phase.
- activities: array of 2–3 concrete study activities (practice, reading, quiz, project).
- Progress logically: foundational → intermediate → advanced → project/review.
- Topics must be specific and actionable, not vague.
- Do NOT include any text outside the JSON array.
- Do NOT wrap in markdown code fences.
`.trim();

    return [
        { role: "system", content: systemPrompt },
        { role: "user", content: `Goal: "${goal}"\nDuration: ${durationDays} days\nGenerate the roadmap now.` },
    ];
};

// ══════════════════════════════════════════════════════════════════
// SERVICE FUNCTIONS
// ══════════════════════════════════════════════════════════════════

/**
 * Generates a new AI study roadmap and persists it.
 */
const generateRoadmap = async ({ userId, goal, durationDays }) => {
    if (!userId || !goal) throw new Error("generateRoadmap: userId and goal are required.");
    const days = Math.max(1, Math.min(365, Number(durationDays) || 30));

    // ── Call Groq AI ──────────────────────────────────────────────
    const completion = await groq.chat.completions.create({
        model: "llama-3.3-70b-versatile",
        messages: buildRoadmapMessages(goal, days),
        temperature: 0.5,
        max_tokens: 2000,
    });

    const raw = completion.choices?.[0]?.message?.content?.trim() || "[]";

    // ── Parse JSON response ───────────────────────────────────────
    let phases = [];
    try {
        // Strip any accidental markdown code fences
        const cleaned = raw
            .replace(/^```(?:json)?\s*/i, "")
            .replace(/\s*```$/i, "")
            .trim();
        phases = JSON.parse(cleaned);
        if (!Array.isArray(phases)) throw new Error("Not an array");
    } catch (err) {
        console.error("[roadmapService] JSON parse failed:", err.message, "\nRaw:", raw);
        throw new Error("AI returned an invalid roadmap format. Please try again.");
    }

    // Sanitise each phase
    const sanitisedPhases = phases.map((p, i) => ({
        weekLabel: String(p.weekLabel || `Week ${i + 1}`).slice(0, 50),
        title: String(p.title || "Study Phase").slice(0, 100),
        topics: (Array.isArray(p.topics) ? p.topics : []).map(String).slice(0, 8),
        activities: (Array.isArray(p.activities) ? p.activities : []).map(String).slice(0, 5),
        completed: false,
        completedAt: null,
        masteryLinked: false,
    }));

    const roadmap = await Roadmap.create({
        userId,
        goal: goal.trim().slice(0, 300),
        durationDays: days,
        status: "active",
        phases: sanitisedPhases,
        completedPhases: 0,
    });

    return roadmap;
};

/**
 * Returns all roadmaps for a user, sorted newest first.
 */
const getUserRoadmaps = async (userId) => {
    if (!userId) throw new Error("getUserRoadmaps: userId is required.");
    return Roadmap.find({ userId }).sort({ createdAt: -1 }).lean();
};

/**
 * Returns a single roadmap belonging to the user.
 */
const getRoadmapById = async ({ userId, roadmapId }) => {
    if (!userId || !roadmapId) throw new Error("getRoadmapById: userId and roadmapId are required.");
    const roadmap = await Roadmap.findOne({ _id: roadmapId, userId });
    if (!roadmap) throw Object.assign(new Error("Roadmap not found."), { status: 404 });
    return roadmap;
};

/**
 * Marks a specific phase as complete and links to the mastery engine.
 * Fires trackQuestion for each topic in the phase (treated as questions asked).
 */
const completePhase = async ({ userId, roadmapId, phaseIndex }) => {
    if (!userId || !roadmapId) throw new Error("completePhase: userId and roadmapId are required.");

    const roadmap = await Roadmap.findOne({ _id: roadmapId, userId });
    if (!roadmap) throw Object.assign(new Error("Roadmap not found."), { status: 404 });

    const idx = Number(phaseIndex);
    if (isNaN(idx) || idx < 0 || idx >= roadmap.phases.length) {
        throw Object.assign(new Error("Invalid phase index."), { status: 400 });
    }

    const phase = roadmap.phases[idx];

    if (phase.completed) {
        // Already done — return as-is
        return roadmap;
    }

    // Mark phase complete
    phase.completed = true;
    phase.completedAt = new Date();

    // Update roadmap counters & status
    roadmap.completedPhases = roadmap.phases.filter((p) => p.completed).length;
    if (roadmap.completedPhases === roadmap.phases.length) {
        roadmap.status = "completed";
    }

    // ── Link to Mastery Engine ────────────────────────────────────
    if (!phase.masteryLinked && phase.topics.length > 0) {
        /**
         * When a user completes a phase they have:
         *   - Studied the topics deeply  → trackQuestion (engagement, 25%)
         *   - Demonstrated understanding → trackQuizResult (quiz accuracy 40% + consistency 15%)
         *
         * We simulate a strong quiz result (8 correct / 10 total) per topic,
         * which drives all 4 mastery components meaningfully.
         */
        const masteryUpdates = phase.topics.flatMap((topic) => {
            const normTopic = topic.toLowerCase().trim();
            return [
                // Engagement signal: user studied this topic
                trackQuestion({
                    userId,
                    topic: normTopic,
                    message: topic,
                    isFollowUp: true, // count as deep question — they completed a full phase
                }).catch((err) =>
                    console.warn("[roadmapService] trackQuestion failed:", topic, err.message)
                ),

                // Quiz/mastery signal: simulate completing the phase = passing a quiz
                trackQuizResult({
                    userId,
                    topic: normTopic,
                    correctAnswers: 8,
                    wrongAnswers: 2,
                    totalQuestions: 10,
                    weakConcept: null,
                }).catch((err) =>
                    console.warn("[roadmapService] trackQuizResult failed:", topic, err.message)
                ),
            ];
        });

        // Also track at the extracted goal-keyword level for the Progress dashboard
        const goalKeyword = extractTopic(roadmap.goal);
        if (goalKeyword && goalKeyword !== "general") {
            masteryUpdates.push(
                trackQuestion({ userId, topic: goalKeyword, message: roadmap.goal }).catch(
                    (err) => console.warn("[roadmapService] goal trackQuestion failed:", err.message)
                ),
                trackQuizResult({
                    userId,
                    topic: goalKeyword,
                    correctAnswers: 8,
                    wrongAnswers: 2,
                    totalQuestions: 10,
                }).catch(
                    (err) => console.warn("[roadmapService] goal trackQuizResult failed:", err.message)
                )
            );
        }

        await Promise.allSettled(masteryUpdates);
        phase.masteryLinked = true;
    }

    await roadmap.save();
    return roadmap;
};

/**
 * Deletes a roadmap that belongs to the user.
 */
const deleteRoadmap = async ({ userId, roadmapId }) => {
    if (!userId || !roadmapId) throw new Error("deleteRoadmap: userId and roadmapId are required.");
    const result = await Roadmap.deleteOne({ _id: roadmapId, userId });
    if (result.deletedCount === 0) {
        throw Object.assign(new Error("Roadmap not found."), { status: 404 });
    }
    return { deleted: true };
};

// ── Exports ───────────────────────────────────────────────────────
module.exports = {
    generateRoadmap,
    getUserRoadmaps,
    getRoadmapById,
    completePhase,
    deleteRoadmap,
};
