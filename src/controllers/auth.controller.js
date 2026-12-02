const crypto = require('crypto');
const ms = require('../utils/ms');
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const ApiResponse = require('../utils/ApiResponse');
const User = require('../models/user.model');
const Shop = require('../models/shop.model');
const { getCompanyRate } = require('../utils/commission');
const env = require('../config/env');
const { generateAccessToken, generateRefreshToken, verifyRefreshToken } = require('../utils/jwt');
const { generateOtp, hashOtp, compareOtp, getOtpExpiry } = require('../utils/otp');
const { sendOtpEmail } = require('../utils/mailer');

const cookieBaseOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: env.NODE_ENV === 'production' ? 'none' : 'lax',
};

const setAuthCookies = (res, accessToken, refreshToken) => {
  res.cookie('accessToken', accessToken, {
    ...cookieBaseOptions,
    maxAge: ms(env.JWT_ACCESS_EXPIRES_IN),
  });
  res.cookie('refreshToken', refreshToken, {
    ...cookieBaseOptions,
    maxAge: ms(env.JWT_REFRESH_EXPIRES_IN),
    path: '/api/auth/refresh-token',
  });
};

const clearAuthCookies = (res) => {
  res.clearCookie('accessToken', cookieBaseOptions);
  res.clearCookie('refreshToken', { ...cookieBaseOptions, path: '/api/auth/refresh-token' });
};

const issueTokens = async (user) => {
  const accessToken = generateAccessToken({ sub: user._id.toString(), role: user.role });
  const refreshToken = generateRefreshToken({ sub: user._id.toString() });
  await user.setRefreshToken(refreshToken);
  await user.save({ validateBeforeSave: false });
  return { accessToken, refreshToken };
};

const issueAndSendOtp = async (user, purpose) => {
  const otp = generateOtp();
  user.otpHash = await hashOtp(otp);
  user.otpExpiry = getOtpExpiry();
  user.otpPurpose = purpose;
  await user.save({ validateBeforeSave: false });
  await sendOtpEmail({ to: user.email, name: user.name, otp, purpose });
};

const getAvailableRoles = async (user) => {
  if (user.role === 'staff' || user.role === 'admin') return [user.role];
  if (user.role === 'shopkeeper') return ['shopper', 'shopkeeper'];

  const canBeShopkeeper =
    user.shopkeeperEnabled ||
    Boolean(user.businessType) ||
    Boolean(await Shop.exists({ owner: user._id }));

  return canBeShopkeeper ? ['shopper', 'shopkeeper'] : ['shopper'];
};

// POST /api/auth/signup
const signup = asyncHandler(async (req, res) => {
  const { name, email, password, role, businessType } = req.body;

  const existingUser = await User.findOne({ email });
  if (existingUser) {
    throw new ApiError(409, 'An account with this email already exists');
  }

  const referralCode = req.body.referralCode?.trim().toUpperCase();
  let referringStaff = null;
  if (referralCode) {
    referringStaff = await User.findOne({
      staffReferralCode: referralCode,
      role: 'staff',
      isBlocked: false,
      deletedAt: null,
    }).select('_id');
    if (!referringStaff) {
      throw new ApiError(400, 'Referral code is invalid or inactive');
    }
  }

  const user = await User.create({
    name,
    email,
    password,
    role: role || 'shopper',
    shopkeeperEnabled: role === 'shopkeeper',
    businessType: role === 'shopkeeper' ? businessType : null,
    referredByStaff: referringStaff?._id || null,
  });
  await issueAndSendOtp(user, 'verify-email');

  res
    .status(201)
    .json(
      new ApiResponse(
        201,
        { email: user.email },
        'Account created. An OTP has been sent to your email to verify your account'
      )
    );
});

// POST /api/auth/verify-email
const verifyEmail = asyncHandler(async (req, res) => {
  const { email, otp } = req.body;

  const user = await User.findOne({ email }).select('+otpHash +otpExpiry +otpPurpose');
  if (!user) {
    throw new ApiError(404, 'No account found with this email');
  }

  if (user.isVerified) {
    throw new ApiError(400, 'This account is already verified');
  }

  if (user.otpPurpose !== 'verify-email' || !user.otpExpiry || user.otpExpiry < new Date()) {
    throw new ApiError(400, 'OTP is invalid or has expired, please request a new one');
  }

  if (!(await compareOtp(otp, user.otpHash))) {
    throw new ApiError(400, 'OTP is incorrect');
  }

  user.isVerified = true;
  user.clearOtp();

  const { accessToken, refreshToken } = await issueTokens(user);
  setAuthCookies(res, accessToken, refreshToken);

  res
    .status(200)
    .json(new ApiResponse(200, { user, accessToken }, 'Email verified successfully'));
});

// POST /api/auth/resend-otp
const resendOtp = asyncHandler(async (req, res) => {
  const { email } = req.body;

  const user = await User.findOne({ email, deletedAt: null });
  if (!user) {
    throw new ApiError(404, 'No account found with this email');
  }

  if (user.isVerified) {
    throw new ApiError(400, 'This account is already verified');
  }

  await issueAndSendOtp(user, 'verify-email');

  res.status(200).json(new ApiResponse(200, null, 'A new OTP has been sent to your email'));
});

// POST /api/auth/login
const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const user = await User.findOne({ email }).select('+password');
  if (!user || !(await user.comparePassword(password))) {
    throw new ApiError(401, 'Invalid email or password');
  }

  if (!user.isVerified) {
    throw new ApiError(403, 'Please verify your email before logging in');
  }

  if (user.isBlocked) {
    throw new ApiError(403, 'Your account has been blocked');
  }
  if (user.deletedAt) {
    throw new ApiError(403, 'Your account has been deactivated');
  }

  if (user.role === 'staff' && user.passwordSetupRequired) {
    throw new ApiError(403, 'Set your password using the password setup link before signing in');
  }

  const { accessToken, refreshToken } = await issueTokens(user);
  setAuthCookies(res, accessToken, refreshToken);

  res.status(200).json(new ApiResponse(200, { user, accessToken }, 'Logged in successfully'));
});

// POST /api/auth/logout
const logout = asyncHandler(async (req, res) => {
  await User.findByIdAndUpdate(req.user._id, { refreshTokenHash: null });
  clearAuthCookies(res);
  res.status(200).json(new ApiResponse(200, null, 'Logged out successfully'));
});

// POST /api/auth/refresh-token
const refreshToken = asyncHandler(async (req, res) => {
  const incomingRefreshToken = req.cookies?.refreshToken || req.body?.refreshToken;

  if (!incomingRefreshToken) {
    throw new ApiError(401, 'Refresh token is missing');
  }

  let decoded;
  try {
    decoded = verifyRefreshToken(incomingRefreshToken);
  } catch (error) {
    throw new ApiError(401, 'Refresh token is invalid or expired');
  }

  const user = await User.findById(decoded.sub).select('+refreshTokenHash');
  if (!user || user.isBlocked || user.deletedAt || !(await user.compareRefreshToken(incomingRefreshToken))) {
    throw new ApiError(401, 'Refresh token is invalid or has been revoked');
  }

  const { accessToken, refreshToken: newRefreshToken } = await issueTokens(user);
  setAuthCookies(res, accessToken, newRefreshToken);

  res
    .status(200)
    .json(new ApiResponse(200, { accessToken }, 'Access token refreshed successfully'));
});

// GET /api/auth/me
const myProfile = asyncHandler(async (req, res) => {
  const primaryShop = await Shop.findOne({ owner: req.user._id })
    .sort({ createdAt: 1, _id: 1 })
    .select('commissionRate businessCategories')
    .lean();
  const user = req.user.toObject();
  const availableRoles = await getAvailableRoles(req.user);
  if (primaryShop) {
    user.taxRate = primaryShop.commissionRate ?? getCompanyRate(primaryShop.businessCategories?.[0]);
  }

  res.status(200).json(new ApiResponse(200, { user, availableRoles }, 'Profile fetched successfully'));
});

// POST /api/auth/switch-role
const switchRole = asyncHandler(async (req, res) => {
  const user = req.user;
  const { role } = req.body;

  if (user.role !== 'shopper' && user.role !== 'shopkeeper') {
    throw new ApiError(403, 'Only shopper and shopkeeper accounts can switch roles');
  }

  if (role === 'shopkeeper' && !(await getAvailableRoles(user)).includes('shopkeeper')) {
    throw new ApiError(403, 'Register a shop before switching to shopkeeper mode');
  }

  if (user.role === 'shopkeeper' && role === 'shopper') {
    user.shopkeeperEnabled = true;
  }
  user.role = role;
  await user.save();

  const accessToken = generateAccessToken({ sub: user._id.toString(), role: user.role });
  res.cookie('accessToken', accessToken, {
    ...cookieBaseOptions,
    maxAge: ms(env.JWT_ACCESS_EXPIRES_IN),
  });

  const availableRoles = await getAvailableRoles(user);
  res.status(200).json(
    new ApiResponse(200, { user, availableRoles, accessToken }, 'Role switched successfully')
  );
});

// PATCH /api/auth/me
const updateProfile = asyncHandler(async (req, res) => {
  const user = req.user;
  const { name, phoneNumber, shopName, address, description, image, categories } = req.body;

  if (name !== undefined) user.name = name;
  if (phoneNumber !== undefined) user.phoneNumber = phoneNumber || null;

  const businessFields = [shopName, address, description, image, categories].some(
    (value) => value !== undefined
  );
  if (businessFields && user.role !== 'shopkeeper') {
    throw new ApiError(403, 'Only shopkeeper accounts can update business profile fields');
  }

  if (shopName !== undefined) user.shopName = shopName;
  if (address !== undefined) user.businessAddress = address;
  if (description !== undefined) user.businessDescription = description || null;
  if (image !== undefined) user.businessImage = image || null;
  if (categories !== undefined) user.businessCategories = [...new Set(categories)];

  await user.save();
  res.status(200).json(new ApiResponse(200, { user }, 'Profile updated successfully'));
});

// POST /api/auth/change-password
const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const user = await User.findById(req.user._id).select('+password');

  if (!user || !(await user.comparePassword(currentPassword))) {
    throw new ApiError(400, 'Current password is incorrect');
  }
  if (currentPassword === newPassword) {
    throw new ApiError(400, 'New password must be different from the current password');
  }

  user.password = newPassword;
  await user.setRefreshToken(null);
  await user.save();
  clearAuthCookies(res);

  res.status(200).json(new ApiResponse(200, null, 'Password changed successfully, please log in again'));
});

// POST /api/auth/forgot-password
const forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body;

  const user = await User.findOne({ email, deletedAt: null });
  if (user) {
    await issueAndSendOtp(user, 'reset-password');
  }

  // Always respond the same way so we don't leak which emails are registered.
  res
    .status(200)
    .json(new ApiResponse(200, null, 'If an account exists for this email, a password reset OTP has been sent'));
});

// POST /api/auth/reset-password
const resetPassword = asyncHandler(async (req, res) => {
  const { email, otp, newPassword } = req.body;

  const user = await User.findOne({ email, deletedAt: null }).select('+otpHash +otpExpiry +otpPurpose');
  if (!user) {
    throw new ApiError(404, 'No account found with this email');
  }

  if (user.otpPurpose !== 'reset-password' || !user.otpExpiry || user.otpExpiry < new Date()) {
    throw new ApiError(400, 'OTP is invalid or has expired, please request a new one');
  }

  if (!(await compareOtp(otp, user.otpHash))) {
    throw new ApiError(400, 'OTP is incorrect');
  }

  user.password = newPassword;
  user.clearOtp();
  user.passwordSetupTokenHash = null;
  user.passwordSetupTokenExpiry = null;
  if (user.role === 'staff') user.passwordSetupRequired = false;
  await user.setRefreshToken(null); // revoke any existing sessions
  await user.save();

  res.status(200).json(new ApiResponse(200, null, 'Password reset successfully, please log in'));
});

// POST /api/auth/set-password-with-token
const setPasswordWithToken = asyncHandler(async (req, res) => {
  const { token, newPassword } = req.body;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const user = await User.findOne({
    passwordSetupTokenHash: tokenHash,
    role: 'staff',
    passwordSetupRequired: true,
    isBlocked: false,
    deletedAt: null,
  }).select('+passwordSetupTokenHash +passwordSetupTokenExpiry');

  if (!user || !user.passwordSetupTokenExpiry || user.passwordSetupTokenExpiry < new Date()) {
    throw new ApiError(400, 'This password setup link is invalid or has expired. Ask your administrator to send a new one.');
  }

  user.password = newPassword;
  user.passwordSetupRequired = false;
  user.passwordSetupTokenHash = null;
  user.passwordSetupTokenExpiry = null;
  user.clearOtp();
  await user.setRefreshToken(null);
  await user.save();

  res.status(200).json(new ApiResponse(200, null, 'Password set successfully, please log in'));
});

module.exports = {
  signup,
  verifyEmail,
  resendOtp,
  login,
  logout,
  refreshToken,
  myProfile,
  switchRole,
  updateProfile,
  changePassword,
  forgotPassword,
  resetPassword,
  setPasswordWithToken,
};
