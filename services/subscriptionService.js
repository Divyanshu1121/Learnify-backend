const PLAN_LIMITS = {
    free: {
        documents: 3,        // Total lifetime
        summaries: 5,        // Total lifetime
        flashcards: 20,      // Total lifetime
        quizzes: 3,          // Daily
        examPrep: 2,         // Daily
        roadmaps: 1,         // Total lifetime
        export: false
    },
    pro: {
        documents: 50,       // Monthly (soft cap for now)
        summaries: 50,       // Monthly (soft cap for now)
        flashcards: Infinity,
        quizzes: 15,         // Daily
        examPrep: 20,        // Daily
        roadmaps: 10,        // Monthly (soft cap for now)
        export: true
    }
};

exports.checkLimit = (user, feature) => {
    const plan = user.plan || 'free';
    const limits = PLAN_LIMITS[plan];

    if (!limits) return false;

    // Daily Limits (Quizzes & Exam Prep)
    if (feature === 'quizzes' || feature === 'examPrep') {
        const dailyLimit = PLAN_LIMITS[plan][feature];
        const usageKey = feature === 'quizzes' ? 'quizUsage' : 'examUsage';
        const usage = user[usageKey] || { count: 0, limitReachedAt: null };

        if (usage.limitReachedAt) {
            const lastReached = new Date(usage.limitReachedAt);
            const now = new Date();
            const diffHours = (now - lastReached) / (1000 * 60 * 60);

            if (diffHours < 24) {
                const remaining = Math.ceil(24 - diffHours);
                throw new Error(`Daily ${feature} limit reached. Please try again after ${remaining} hours.`);
            }
        }

        if (usage.count >= dailyLimit && !usage.limitReachedAt) {
            throw new Error(`Daily ${feature} limit (${dailyLimit}) reached. Upgrade to Pro for more.`);
        }

        return true;
    }

    // Boolean features (e.g., chat, export)
    if (typeof limits[feature] === 'boolean') {
        if (!limits[feature]) {
            throw new Error(`Upgrade to Pro to access ${feature}`);
        }
        return true;
    }

    // Numeric limits (Total lifetime or other features)
    const usageKey = `${feature}Generated`;
    // Mapping feature name to usage key if inconsistent
    const map = {
        documents: 'documentsUploaded',
        summaries: 'summariesGenerated',
        flashcards: 'flashcardsGenerated',
        quizzes: 'quizzesGenerated' // This is total lifetime, keeping it as legacy or just secondary metric
    };

    const actualUsageKey = map[feature] || usageKey;
    const currentUsage = user.usage?.[actualUsageKey] || 0;

    if (limits[feature] !== Infinity && currentUsage >= limits[feature]) {
        throw new Error(`Free plan limit reached for ${feature}. Upgrade to Pro for unlimited access.`);
    }

    return true;
};

exports.incrementUsage = async (user, feature) => {
    // 1. Handle Daily Limits
    if (feature === 'quizzes' || feature === 'examPrep') {
        const plan = user.plan || 'free';
        const dailyLimit = PLAN_LIMITS[plan][feature];
        const usageKey = feature === 'quizzes' ? 'quizUsage' : 'examUsage';

        if (!user[usageKey]) user[usageKey] = { count: 0, limitReachedAt: null };

        // Check if we need to reset
        if (user[usageKey].limitReachedAt) {
            const lastReached = new Date(user[usageKey].limitReachedAt);
            const now = new Date();
            const diffHours = (now - lastReached) / (1000 * 60 * 60);

            if (diffHours >= 24) {
                user[usageKey].count = 0;
                user[usageKey].limitReachedAt = null;
            }
        }

        user[usageKey].count += 1;

        if (user[usageKey].count >= dailyLimit) {
            if (!user[usageKey].limitReachedAt) {
                user[usageKey].limitReachedAt = new Date();
            }
        }
    }

    const map = {
        documents: 'documentsUploaded',
        summaries: 'summariesGenerated',
        flashcards: 'flashcardsGenerated',
        quizzes: 'quizzesGenerated',
        examPrep: 'examPrepGenerated',
        roadmaps: 'roadmapsGenerated'
    };
    const usageKey = map[feature];

    if (!usageKey) return;

    if (!user.usage) user.usage = {};
    user.usage[usageKey] = (user.usage[usageKey] || 0) + 1;

    // Mark modified for nested objects if needed, specifically quizUsage is mixed type but under root is ok
    // user.markModified('quizUsage'); // Mongoose Mixed types need this, but here it's defined in schema.

    await user.save();
};
