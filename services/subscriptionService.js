const PLAN_LIMITS = {
    free: {
        documents: 3,
        summaries: 5,
        flashcards: 3,
        quizzes: 3,
        export: false,
        chat: false
    },
    pro: {
        documents: Infinity,
        summaries: Infinity,
        flashcards: Infinity,
        quizzes: Infinity,
        export: true,
        chat: true
    }
};

exports.checkLimit = (user, feature) => {
    const plan = user.plan || 'free';
    const limits = PLAN_LIMITS[plan];

    if (!limits) return false;

    // Daily Quiz Limit Logic
    if (feature === 'quizzes') {
        const dailyLimit = plan === 'pro' ? 8 : 3;
        const usage = user.quizUsage || { count: 0, limitReachedAt: null };

        if (usage.limitReachedAt) {
            const lastReached = new Date(usage.limitReachedAt);
            const now = new Date();
            const diffHours = (now - lastReached) / (1000 * 60 * 60);

            if (diffHours < 24) {
                const remaining = Math.ceil(24 - diffHours);
                throw new Error(`Daily quiz limit reached. Please try again after ${remaining} hours.`);
            }
        }

        // Edge case: if count is somehow above limit but limitReachedAt wasn't set (legacy), or just checking
        if (usage.count >= dailyLimit && !usage.limitReachedAt) {
            // In increment we set the date, but here we just block if full. 
            // Ideally this state implies we are AT limit.
            // We can allow one check to pass if we reset logic is strictly in increment, 
            // but cleaner to block here if at max. 
            // However, strictly speaking, if limitReachedAt is NOT set, it means they might have just hit count.
            // We will rely on increment to set the timer. 
            // But if they are at 3/3, they cannot start 4th.
            throw new Error(`Daily quiz limit (${dailyLimit}) reached.`);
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
    // 1. Handle Daily Quiz Limit
    if (feature === 'quizzes') {
        const plan = user.plan || 'free';
        const dailyLimit = plan === 'pro' ? 8 : 3;

        if (!user.quizUsage) user.quizUsage = { count: 0, limitReachedAt: null };

        // Check if we need to reset
        if (user.quizUsage.limitReachedAt) {
            const lastReached = new Date(user.quizUsage.limitReachedAt);
            const now = new Date();
            const diffHours = (now - lastReached) / (1000 * 60 * 60);

            if (diffHours >= 24) {
                user.quizUsage.count = 0;
                user.quizUsage.limitReachedAt = null;
            }
        }

        user.quizUsage.count += 1;

        if (user.quizUsage.count >= dailyLimit) {
            // Set timestamp if just hitting the limit
            if (!user.quizUsage.limitReachedAt) {
                user.quizUsage.limitReachedAt = new Date();
            }
        }

        // Fallthrough to update total usage stats as well
    }

    const map = {
        documents: 'documentsUploaded',
        summaries: 'summariesGenerated',
        flashcards: 'flashcardsGenerated',
        quizzes: 'quizzesGenerated'
    };
    const usageKey = map[feature];

    if (!usageKey) return;

    if (!user.usage) user.usage = {};
    user.usage[usageKey] = (user.usage[usageKey] || 0) + 1;

    // Mark modified for nested objects if needed, specifically quizUsage is mixed type but under root is ok
    // user.markModified('quizUsage'); // Mongoose Mixed types need this, but here it's defined in schema.

    await user.save();
};
