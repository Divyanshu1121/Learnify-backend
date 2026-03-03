const express = require('express');
const router = express.Router();
const protect = require('../middleware/auth');
const { createSubscription, verifySubscription, handleWebhook } = require('../controllers/paymentController');

// @desc    Get PayPal Plan ID based on country
// @route   POST /api/payment/create-subscription
// @access  Private
router.post('/create-subscription', protect, createSubscription);

// @desc    Verify PayPal Subscription after approval
// @route   POST /api/payment/verify-subscription
// @access  Private
router.post('/verify-subscription', protect, verifySubscription);

// @desc    PayPal Webhook
// @route   POST /api/payment/webhook
// @access  Public
router.post('/webhook', handleWebhook);

module.exports = router;
