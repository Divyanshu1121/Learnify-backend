const User = require("../models/User");
const bcrypt = require('bcryptjs');
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { OAuth2Client } = require('google-auth-library');
const axios = require('axios');

const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

const detectCountry = async (ip) => {
    try {
        // Skip for localhost
        if (ip === '::1' || ip === '127.0.0.1' || ip.includes('::ffff:127.0.0.1')) {
            return 'IN'; // Default to IN for development if on local
        }
        const response = await axios.get(`https://ipapi.co/${ip}/json/`);
        return response.data.country_code || 'US';
    } catch (error) {
        console.error('Country detection failed:', error.message);
        return 'US'; // Default fallback
    }
};


const generateToken = (id) => {
    return jwt.sign({ id }, process.env.JWT_SECRET, { expiresIn: "7d" });
};

exports.register = async (req, res, next) => {
    try {
        const { name, email, password } = req.body;

        if (!name || !email || !password) {
            res.status(400);
            throw new Error("All Fields Required");
        }

        const userExists = await User.findOne({ email });
        if (userExists) {
            res.status(400);
            throw new Error("User Already Exists");
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
        const country = await detectCountry(ip);

        const user = await User.create({
            name, email, password: hashedPassword, country
        });

        res.status(201).json({
            success: true,
            token: generateToken(user._id),
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                plan: user.plan,
                country: user.country,
                usage: user.usage,
                quizUsage: user.quizUsage,
            },
        });
    }
    catch (error) {
        next(error);
    }
};

// Helper to update streak
const updateStreak = async (user) => {
    const today = new Date();
    const lastLogin = user.lastLoginDate ? new Date(user.lastLoginDate) : null;

    if (lastLogin) {
        // Create dates without time for accurate day comparison
        const todayDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
        const lastLoginDate = new Date(lastLogin.getFullYear(), lastLogin.getMonth(), lastLogin.getDate());

        const diffTime = Math.abs(todayDate - lastLoginDate);
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

        if (diffDays === 0) {
            // Same day, do nothing
        } else if (diffDays === 1) {
            // Consecutive day
            user.streak = (user.streak || 0) + 1;
        } else {
            // Missed a day
            user.streak = 1;
        }
    } else {
        user.streak = 1;
    }

    user.lastLoginDate = today;
    await user.save();
    return user;
};

exports.login = async (req, res, next) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            res.status(400);
            throw new Error("Email and Password Required");
        }

        let user = await User.findOne({ email });
        if (!user) {
            res.status(401);
            throw new Error("Invalid Credentials");
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            res.status(401);
            throw new Error("Invalid Credentials");
        }

        // Update streak
        user = await updateStreak(user);

        // Update country if missing or default
        if (!user.country || user.country === 'US') {
            const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
            user.country = await detectCountry(ip);
            await user.save();
        }

        res.status(200).json({
            success: true,
            token: generateToken(user._id),
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                streak: user.streak,
                plan: user.plan,
                country: user.country,
                usage: user.usage,
            },
        });
    } catch (error) {
        next(error);
    }
};

exports.googleLogin = async (req, res, next) => {
    try {
        const { token } = req.body;
        const ticket = await client.verifyIdToken({
            idToken: token,
            audience: process.env.GOOGLE_CLIENT_ID,
        });

        const { name, email, sub: googleId } = ticket.getPayload();

        let user = await User.findOne({ email });

        if (user) {
            // User exists, log them in
            if (!user.googleId) {
                user.googleId = googleId;
                await user.save();
            }
            if (!user.provider) {
                // Backward compatibility or default safe behavior
                // user.provider = 'google'; // Optional: update provider
                await user.save();
            }
        } else {
            // Create new user
            const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
            const country = await detectCountry(ip);

            user = await User.create({
                name,
                email,
                provider: 'google',
                googleId,
                country
                // No password for Google users
            });
        }

        // Update streak
        user = await updateStreak(user);

        // Update country if missing or default
        if (!user.country || user.country === 'US') {
            const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
            user.country = await detectCountry(ip);
            await user.save();
        }

        res.status(200).json({
            success: true,
            token: generateToken(user._id),
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                streak: user.streak,
                plan: user.plan,
                country: user.country,
                usage: user.usage,
            },
        });
    } catch (error) {
        next(error);
    }
};

exports.getMe = async (req, res, next) => {
    try {
        let user = await User.findById(req.user.id);
        if (!user) {
            res.status(404);
            throw new Error("User not found");
        }

        // Update streak on page load too!
        user = await updateStreak(user);

        res.status(200).json({
            success: true,
            user: {
                id: user._id,
                name: user.name,
                email: user.email,
                streak: user.streak,
                plan: user.plan,
                country: user.country,
                usage: user.usage,
                quizUsage: user.quizUsage,
            },
        });
    } catch (error) {
        next(error);
    }
};

exports.forgotPassword = async (req, res, next) => {
    try {
        const { email } = req.body;

        if (!email) {
            res.status(400);
            throw new Error("Email is required");
        }
        const user = await User.findOne({ email });

        if (!user) {
            res.status(400);
            throw new Error("User not found");
        }

        const resetToken = user.getResetPasswordToken();
        await user.save({ validateBeforeSave: false });

        const resetUrl = `${process.env.FRONTEND_URL}/reset-password/${resetToken}`;

        res.status(200).json({
            success: true,
            message: "Password Reset Token Generated",
            resetUrl,
        });
    } catch (error) {
        next(error);
    }
};

exports.resetPassword = async (req, res, next) => {
    try {
        const resetToken = req.params.token;
        const { password } = req.body;

        if (!password) {
            res.status(400);
            throw new Error("New password is required");
        }

        const hashedToken = crypto
            .createHash("sha256")
            .update(resetToken)
            .digest("hex");

        const user = await User.findOne({
            resetPasswordToken: hashedToken,
            resetPasswordExpire: { $gt: Date.now() },
        });

        if (!user) {
            res.status(400);
            throw new Error("Invalid or expired token");
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        user.password = hashedPassword;
        user.resetPasswordToken = undefined;
        user.resetPasswordExpire = undefined;
        await user.save();

        res.status(200).json({
            success: true,
            message: "Password reset successful",
        });
    } catch (error) {
        next(error);
    }
};
