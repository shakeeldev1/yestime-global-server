const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: 6,
      select: false,
    },
    role: {
      type: String,
      enum: ['shopper', 'shopkeeper', 'staff', 'admin'],
      default: 'shopper',
    },
    shopkeeperEnabled: {
      type: Boolean,
      default: false,
    },
    businessType: {
      type: String,
      enum: ['shop', 'property', 'car', 'bike', null],
      default: null,
    },
    shopName: {
      type: String,
      trim: true,
      default: null,
    },
    phoneNumber: {
      type: String,
      trim: true,
      default: null,
    },
    businessAddress: {
      type: String,
      trim: true,
      default: null,
    },
    businessDescription: {
      type: String,
      trim: true,
      default: null,
    },
    businessImage: {
      type: String,
      trim: true,
      default: null,
    },
    businessCategories: {
      type: [String],
      enum: ['shopping', 'wholesale', 'petrol_diesel', 'motorcycle_scooty', 'car', 'property', 'crop', 'self_service_saving', 'education', 'factory', 'foodpoint', 'cosmetic', 'jewelry', 'fruit', 'vegetable seller', 'other_custom'],
      default: [],
    },
    shopkeeperRegistrationFee: {
      type: Number,
      default: 0,
    },
    shopkeeperRegisteredAt: {
      type: Date,
      default: null,
    },
    referredByStaff: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    staffReferralCode: {
      type: String,
      trim: true,
      uppercase: true,
      unique: true,
      sparse: true,
    },
    staffCommissionRules: {
      shopper: {
        type: {
          type: String,
          enum: ['fixed', 'percentage'],
          default: 'fixed',
        },
        value: {
          type: Number,
          min: 0,
          default: 0,
        },
      },
      shopkeeper: {
        type: {
          type: String,
          enum: ['fixed', 'percentage'],
          default: 'fixed',
        },
        value: {
          type: Number,
          min: 0,
          default: 0,
        },
      },
    },
    usesGlobalCommissionRules: {
      type: Boolean,
      default: false,
    },
    taxRate: {
      type: Number,
      default: 2.5,
    },
    hasActivatedToken: {
      type: Boolean,
      default: false,
    },
    isBlocked: {
      type: Boolean,
      default: false,
    },
    deletedAt: {
      type: Date,
      default: null,
      index: true,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    refreshTokenHash: {
      type: String,
      default: null,
      select: false,
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    passwordSetupRequired: {
      type: Boolean,
      default: false,
    },
    otpHash: {
      type: String,
      default: null,
      select: false,
    },
    otpExpiry: {
      type: Date,
      default: null,
      select: false,
    },
    otpPurpose: {
      type: String,
      enum: ['verify-email', 'reset-password', null],
      default: null,
      select: false,
    },
    passwordSetupTokenHash: {
      type: String,
      default: null,
      select: false,
    },
    passwordSetupTokenExpiry: {
      type: Date,
      default: null,
      select: false,
    },
  },
  { timestamps: true }
);

userSchema.pre('save', async function hashPassword(next) {
  if (!this.isModified('password')) return next();
  this.password = await bcrypt.hash(this.password, 10);
  next();
});

userSchema.methods.comparePassword = function comparePassword(candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

userSchema.methods.setRefreshToken = async function setRefreshToken(token) {
  this.refreshTokenHash = token ? await bcrypt.hash(token, 10) : null;
};

userSchema.methods.compareRefreshToken = function compareRefreshToken(token) {
  if (!this.refreshTokenHash) return Promise.resolve(false);
  return bcrypt.compare(token, this.refreshTokenHash);
};

userSchema.methods.clearOtp = function clearOtp() {
  this.otpHash = null;
  this.otpExpiry = null;
  this.otpPurpose = null;
};

userSchema.methods.toJSON = function toJSON() {
  const obj = this.toObject();
  delete obj.password;
  delete obj.refreshTokenHash;
  delete obj.otpHash;
  delete obj.otpExpiry;
  delete obj.otpPurpose;
  delete obj.passwordSetupTokenHash;
  delete obj.passwordSetupTokenExpiry;
  delete obj.__v;
  return obj;
};

module.exports = mongoose.model('User', userSchema);
