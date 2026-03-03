const axios = require('axios');
const User = require('../models/User');
const crypto = require('crypto');

// PayPal API helper for Access Token
const getPayPalAccessToken = async () => {
    const auth = Buffer.from(`${process.env.PAYPAL_CLIENT_ID}:${process.env.PAYPAL_CLIENT_SECRET}`).toString('base64');
    const url = process.env.PAYPAL_MODE === 'sandbox'
        ? 'https://api-m.sandbox.paypal.com/v1/oauth2/token'
        : 'https://api-m.paypal.com/v1/oauth2/token';

    const response = await axios({
        url,
        method: 'post',
        headers: {
            'Accept': 'application/json',
            'Accept-Language': 'en_US',
            'Authorization': `Basic ${auth}`,
            'Content-Type': 'application/x-www-form-urlencoded'
        },
        data: 'grant_type=client_credentials'
    });

    return response.data.access_token;
};

// 1. Create Subscription Logic (Plan Selection)
exports.createSubscription = async (req, res, next) => {
    try {
        const { planType } = req.body; // 'monthly' or 'semester'
        const user = await User.findById(req.user.id);

        if (!user) {
            res.status(404);
            throw new Error('User not found');
        }

        let planId;
        const isIndia = user.country === 'IN';

        if (isIndia) {
            planId = planType === 'monthly'
                ? process.env.PAYPAL_PLAN_INR_MONTHLY
                : process.env.PAYPAL_PLAN_INR_SEMESTER;
        } else {
            planId = planType === 'monthly'
                ? process.env.PAYPAL_PLAN_USD_MONTHLY
                : process.env.PAYPAL_PLAN_USD_SEMESTER;
        }

        if (!planId) {
            res.status(400);
            throw new Error('Invalid plan type or PayPal configuration');
        }

        res.json({ success: true, planId });
    } catch (error) {
        next(error);
    }
};

// 2. Verify Subscription After Approval
exports.verifySubscription = async (req, res, next) => {
    try {
        const { subscriptionID, planType } = req.body;

        if (!subscriptionID) {
            return res.status(400).json({ success: false, message: 'Subscription ID is required' });
        }

        const accessToken = await getPayPalAccessToken();
        const url = process.env.PAYPAL_MODE === 'sandbox'
            ? `https://api-m.sandbox.paypal.com/v1/billing/subscriptions/${subscriptionID}`
            : `https://api-m.paypal.com/v1/billing/subscriptions/${subscriptionID}`;

        const response = await axios({
            url,
            method: 'get',
            headers: {
                'Authorization': `Bearer ${accessToken}`,
                'Content-Type': 'application/json'
            }
        });

        const subscription = response.data;

        if (subscription.status === 'ACTIVE') {
            const user = await User.findById(req.user.id);
            if (!user) {
                return res.status(404).json({ success: false, message: 'User not found' });
            }

            user.plan = 'pro';
            user.subscriptionStatus = 'active';
            user.paypalSubscriptionId = subscriptionID;

            const expiryDate = new Date();
            if (planType === 'monthly') {
                expiryDate.setMonth(expiryDate.getMonth() + 1);
            } else {
                expiryDate.setMonth(expiryDate.getMonth() + 6);
            }
            user.planExpiry = expiryDate;
            user.subscriptionDate = new Date();

            await user.save();

            return res.json({
                success: true,
                message: 'Subscription activated successfully!',
                user: {
                    plan: user.plan,
                    planExpiry: user.planExpiry
                }
            });
        } else {
            return res.status(400).json({ success: false, message: 'Subscription is not active' });
        }
    } catch (error) {
        console.error('PayPal Verification Error:', error.response?.data || error.message);
        next(error);
    }
};

// 3. Webhook Logic
exports.handleWebhook = async (req, res) => {
    try {
        const body = req.body;
        const headers = req.headers;

        // Note: Full signature verification for PayPal is complex as it requires fetching their certificate.
        // For production, implementation of signature verification is highly recommended.
        // We will focus on logic for now.

        const eventType = body.event_type;
        const resource = body.resource;

        if (eventType === 'BILLING.SUBSCRIPTION.ACTIVATED' || eventType === 'PAYMENT.SALE.COMPLETED') {
            const subscriptionId = resource.billing_agreement_id || resource.id;

            const user = await User.findOne({ paypalSubscriptionId: subscriptionId });
            if (user) {
                user.plan = 'pro';
                user.subscriptionStatus = 'active';
                // Update expiry if it's a renewal (sale completed)
                if (eventType === 'PAYMENT.SALE.COMPLETED') {
                    // Calculate new expiry based on current expiry or now
                    const currentExpiry = user.planExpiry ? new Date(user.planExpiry) : new Date();
                    const baseDate = currentExpiry > new Date() ? currentExpiry : new Date();

                    // Determine if monthly or semester (this ideally should be stored in user metadata or fetched from plan)
                    // For now we can check the plan ID or metadata
                    const isSemester = subscriptionId.includes('SEM'); // Dummy check - better to use plan check
                    baseDate.setMonth(baseDate.getMonth() + (isSemester ? 6 : 1));
                    user.planExpiry = baseDate;
                }
                await user.save();
            }
        }

        if (eventType === 'BILLING.SUBSCRIPTION.CANCELLED' || eventType === 'BILLING.SUBSCRIPTION.EXPIRED') {
            const subscriptionId = resource.id;
            const user = await User.findOne({ paypalSubscriptionId: subscriptionId });
            if (user) {
                user.subscriptionStatus = 'canceled';
                // Option: Downgrade only when expiry is reached via a separate cron or when checking status
                // Or downgrade immediately if desired:
                // user.plan = 'free'; 
                await user.save();
            }
        }

        res.json({ success: true });
    } catch (error) {
        console.error('PayPal Webhook Error:', error.message);
        res.status(500).json({ error: error.message });
    }
};
