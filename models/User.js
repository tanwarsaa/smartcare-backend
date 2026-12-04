const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const SupportingDocumentSchema = new mongoose.Schema({
  originalName: { type: String, required: true },
  storedName: { type: String, required: true },
  mimeType: { type: String, required: true },
  size: { type: Number, required: true },
  uploadedAt: { type: Date, default: Date.now }
}, { _id: true });

const UserSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    trim: true
  },
  email: {
    type: String,
    required: true,
    unique: true,
    trim: true,
    lowercase: true
  },
  password: {
    type: String,
    required: true
  },
  role: {
    type: String,
    enum: ['patient', 'doctor', 'admin'],
    default: 'patient'
  },
  specialization: {
    type: String,
    trim: true,
    default: undefined
  },
  medicalRegistrationNumber: {
    type: String,
    trim: true,
    default: undefined
  },
  supportingDocuments: {
    type: [SupportingDocumentSchema],
    default: []
  },
  verificationStatus: {
    type: String,
    enum: ['pending', 'approved', 'rejected', 'suspended'],
    default: function () {
      return this.role === 'doctor' ? 'pending' : 'approved';
    }
  },
  isVerified: {
    type: Boolean,
    default: function () {
      return this.role !== 'doctor';
    }
  },
  accountStatus: {
    type: String,
    enum: ['active', 'suspended'],
    default: 'active'
  },
  verificationMethod: {
    type: String,
    enum: ['official_registry', 'manual_admin', 'pending', 'not_applicable'],
    default: function () {
      return this.role === 'doctor' ? 'pending' : 'not_applicable';
    }
  },
  registryVerification: {
    status: {
      type: String,
      enum: ['not_checked', 'verified', 'mismatch', 'not_found', 'manual_review_required', 'unavailable'],
      default: 'not_checked'
    },
    registrySource: { type: String, default: null },
    registryCode: { type: String, default: null },
    matchedName: { type: String, default: null },
    matchedCredential: { type: String, default: null },
    details: { type: String, default: null },
    checkedAt: { type: Date, default: null }
  },
  reviewedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null
  },
  reviewedAt: {
    type: Date,
    default: null
  },
  reviewNotes: {
    type: String,
    trim: true,
    default: ''
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

// Enforce at most one admin account at the database index level
UserSchema.index(
  { role: 1 },
  { unique: true, partialFilterExpression: { role: 'admin' } }
);

// Password ko save karne se pehle encrypt (hash) karne ka middleware
UserSchema.pre('save', async function (next) {
  if (!this.isModified('password')) return next();
  try {
    const salt = await bcrypt.genSalt(12);
    this.password = await bcrypt.hash(this.password, salt);
    next();
  } catch (err) {
    next(err);
  }
});

// Password match karne ke liye custom method
UserSchema.methods.comparePassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

module.exports = mongoose.model('User', UserSchema);