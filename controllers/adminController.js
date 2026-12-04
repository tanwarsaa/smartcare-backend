const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const User = require('../models/User');
const SystemConfig = require('../models/SystemConfig');
const SymptomReport = require('../models/SymptomReport');
const Appointment = require('../models/Appointment');
const Emergency = require('../models/Emergency');
const generateToken = require('../utils/generateToken');
const { adminSetupValidation, loginValidation } = require('../validations/authValidation');
const { verifyDoctorWithOfficialRegistry } = require('../services/registryVerificationService');
const { normalizeCaseStatus, ACTIVE_DB_STATUSES, PENDING_DB_STATUSES } = require('../utils/caseHelpers');
const { DOCTOR_DOCS_DIR } = require('./authController');

const ADMIN_SETUP_KEY = 'admin_setup_completed';

const sanitizeUser = (user) => {
  if (!user) return null;
  const plain = typeof user.toObject === 'function' ? user.toObject() : { ...user };
  delete plain.password;
  return plain;
};

const isAdminSetupCompleted = async () => {
  const [config, existingAdmin] = await Promise.all([
    SystemConfig.findOne({ key: ADMIN_SETUP_KEY }),
    User.findOne({ role: 'admin' }).select('_id')
  ]);
  return Boolean((config && config.value === true) || existingAdmin);
};

exports.getSetupStatus = async (_req, res) => {
  try {
    const adminExists = await isAdminSetupCompleted();
    res.json({ adminExists });
  } catch (error) {
    res.status(500).json({ error: 'Failed to check admin setup status.', details: error.message });
  }
};

exports.setupFirstAdmin = async (req, res) => {
  try {
    const alreadyCompleted = await isAdminSetupCompleted();
    if (alreadyCompleted) {
      return res.status(403).json({
        error: 'Admin setup has already been completed. Further admin registration is permanently disabled.'
      });
    }

    const parsed = adminSetupValidation.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Valid email and password are required.'
      });
    }

    const { email, password } = parsed.data;
    const name = parsed.data.name || 'System Admin';

    const existingEmail = await User.findOne({ email });
    if (existingEmail) {
      return res.status(400).json({ error: 'A user with this email already exists.' });
    }

    const adminUser = await User.create({
      name,
      email,
      password,
      role: 'admin',
      verificationStatus: 'approved',
      isVerified: true,
      accountStatus: 'active',
      verificationMethod: 'not_applicable'
    });

    await SystemConfig.create({
      key: ADMIN_SETUP_KEY,
      value: true,
      setupByEmail: email,
      lockedAt: new Date()
    });

    const token = generateToken(adminUser._id, adminUser.role, adminUser.name, null);

    res.status(201).json({
      message: 'First Admin account created. Admin registration is now permanently disabled.',
      token,
      id: adminUser._id,
      name: adminUser.name,
      email: adminUser.email,
      role: adminUser.role
    });
  } catch (error) {
    if (error && error.code === 11000) {
      return res.status(403).json({
        error: 'Admin setup has already been completed. Further admin registration is permanently disabled.'
      });
    }
    res.status(500).json({ error: 'Failed to complete admin setup.', details: error.message });
  }
};

exports.loginAdmin = async (req, res) => {
  try {
    const parsed = loginValidation.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Email and password are required.'
      });
    }

    const { email, password } = parsed.data;
    const user = await User.findOne({ email });

    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (user.role !== 'admin') {
      return res.status(403).json({
        error: 'Access denied. Admin credentials are required for this portal.'
      });
    }

    if (user.accountStatus === 'suspended') {
      return res.status(403).json({
        error: 'This admin account has been suspended.'
      });
    }

    const token = generateToken(user._id, user.role, user.name, null);

    res.json({
      token,
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role
    });
  } catch (error) {
    res.status(500).json({ error: 'Admin login failed.', details: error.message });
  }
};

exports.getDashboardStats = async (_req, res) => {
  try {
    const [
      totalPatients,
      totalDoctors,
      verifiedDoctors,
      pendingApplications,
      rejectedDoctors,
      suspendedDoctors,
      totalMedicalCases,
      pendingCases,
      assignedCases,
      inProgressCases,
      completedCases,
      totalAppointments,
      totalEmergencies
    ] = await Promise.all([
      User.countDocuments({ role: 'patient' }),
      User.countDocuments({ role: 'doctor' }),
      User.countDocuments({ role: 'doctor', verificationStatus: 'approved', isVerified: true }),
      User.countDocuments({ role: 'doctor', verificationStatus: 'pending' }),
      User.countDocuments({ role: 'doctor', verificationStatus: 'rejected' }),
      User.countDocuments({ role: 'doctor', verificationStatus: 'suspended' }),
      SymptomReport.countDocuments({}),
      SymptomReport.countDocuments({ status: { $in: PENDING_DB_STATUSES } }),
      SymptomReport.countDocuments({ status: 'Assigned' }),
      SymptomReport.countDocuments({ status: 'In Progress' }),
      SymptomReport.countDocuments({ status: { $in: ['Completed', 'treated'] } }),
      Appointment.countDocuments({}),
      Emergency.countDocuments({})
    ]);

    res.json({
      totalPatients,
      totalDoctors,
      verifiedDoctors,
      pendingApplications,
      rejectedDoctors,
      suspendedDoctors,
      totalMedicalCases,
      caseBreakdown: {
        pending: pendingCases,
        assigned: assignedCases,
        inProgress: inProgressCases,
        completed: completedCases,
        active: pendingCases + assignedCases + inProgressCases
      },
      totalAppointments,
      totalEmergencies,
      activeDbStatuses: ACTIVE_DB_STATUSES.length
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to load dashboard statistics.', details: error.message });
  }
};

exports.getUsers = async (req, res) => {
  try {
    const { role, verificationStatus, accountStatus, search } = req.query;
    const query = {};

    if (role && ['patient', 'doctor', 'admin'].includes(role)) {
      query.role = role;
    }
    if (verificationStatus && ['pending', 'approved', 'rejected', 'suspended'].includes(verificationStatus)) {
      query.verificationStatus = verificationStatus;
    }
    if (accountStatus && ['active', 'suspended'].includes(accountStatus)) {
      query.accountStatus = accountStatus;
    }

    let users = await User.find(query).select('-password').sort({ createdAt: -1 });

    if (typeof search === 'string' && search.trim()) {
      const needle = search.trim().toLowerCase();
      users = users.filter((u) =>
        (u.name && u.name.toLowerCase().includes(needle)) ||
        (u.email && u.email.toLowerCase().includes(needle)) ||
        (u.medicalRegistrationNumber && u.medicalRegistrationNumber.toLowerCase().includes(needle)) ||
        (u.specialization && u.specialization.toLowerCase().includes(needle))
      );
    }

    res.json(users.map(sanitizeUser));
  } catch (error) {
    res.status(500).json({ error: 'Failed to load users.', details: error.message });
  }
};

exports.getPendingDoctors = async (_req, res) => {
  try {
    const pending = await User.find({
      role: 'doctor',
      verificationStatus: 'pending'
    })
      .select('-password')
      .sort({ createdAt: -1 });

    res.json(pending.map(sanitizeUser));
  } catch (error) {
    res.status(500).json({ error: 'Failed to load pending doctor applications.', details: error.message });
  }
};

exports.getDoctorDocument = async (req, res) => {
  try {
    const { id, docId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id) || !mongoose.Types.ObjectId.isValid(docId)) {
      return res.status(400).json({ error: 'Invalid doctor or document ID format.' });
    }

    const doctor = await User.findById(id).select('-password');
    if (!doctor || doctor.role !== 'doctor') {
      return res.status(404).json({ error: 'Doctor account not found.' });
    }

    const doc = (doctor.supportingDocuments || []).find((d) => d._id.toString() === docId);
    if (!doc) {
      return res.status(404).json({ error: 'Supporting document not found.' });
    }

    const resolvedPath = path.resolve(DOCTOR_DOCS_DIR, doc.storedName);
    if (!resolvedPath.startsWith(DOCTOR_DOCS_DIR + path.sep) && resolvedPath !== DOCTOR_DOCS_DIR) {
      return res.status(403).json({ error: 'Invalid document path.' });
    }
    if (!fs.existsSync(resolvedPath)) {
      return res.status(404).json({ error: 'Document file no longer exists on server.' });
    }

    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    const safeName = (doc.originalName || 'document').replace(/["\r\n]/g, '');
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `${disposition}; filename="${safeName}"`);
    res.sendFile(resolvedPath);
  } catch (error) {
    res.status(500).json({ error: 'Failed to retrieve supporting document.', details: error.message });
  }
};

exports.reverifyDoctorRegistry = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid doctor ID format.' });
    }

    const doctor = await User.findById(id).select('-password');
    if (!doctor || doctor.role !== 'doctor') {
      return res.status(404).json({ error: 'Doctor account not found.' });
    }

    const result = await verifyDoctorWithOfficialRegistry({
      name: doctor.name,
      medicalRegistrationNumber: doctor.medicalRegistrationNumber,
      specialization: doctor.specialization
    });

    const updated = await User.findByIdAndUpdate(
      id,
      {
        $set: {
          registryVerification: {
            status: result.status,
            registrySource: result.registrySource,
            registryCode: result.registryCode,
            matchedName: result.matchedName,
            matchedCredential: result.matchedCredential,
            details: result.details,
            checkedAt: result.checkedAt
          }
        }
      },
      { new: true }
    ).select('-password');

    res.json({
      message: 'Official registry check completed.',
      registryVerification: result,
      doctor: sanitizeUser(updated)
    });
  } catch (error) {
    res.status(500).json({ error: 'Failed to re-verify registry.', details: error.message });
  }
};

const updateDoctorStatus = async (req, res, targetStatus) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid doctor ID format.' });
    }

    const doctor = await User.findById(id).select('-password');
    if (!doctor || doctor.role !== 'doctor') {
      return res.status(404).json({ error: 'Doctor account not found.' });
    }

    const reviewNotes = typeof req.body?.reviewNotes === 'string'
      ? req.body.reviewNotes.trim().slice(0, 500)
      : '';

    const updates = {
      verificationStatus: targetStatus,
      reviewedBy: req.user._id,
      reviewedAt: new Date(),
      reviewNotes
    };

    if (targetStatus === 'approved') {
      updates.isVerified = true;
      updates.accountStatus = 'active';
      updates.verificationMethod =
        doctor.registryVerification?.status === 'verified' ? 'official_registry' : 'manual_admin';
    } else if (targetStatus === 'rejected') {
      updates.isVerified = false;
      updates.accountStatus = 'active';
      updates.verificationMethod = 'manual_admin';
    } else if (targetStatus === 'suspended') {
      updates.isVerified = false;
      updates.accountStatus = 'suspended';
    }

    const updated = await User.findByIdAndUpdate(id, { $set: updates }, { new: true }).select('-password');

    res.json({
      message: `Doctor account ${targetStatus}.`,
      doctor: sanitizeUser(updated)
    });
  } catch (error) {
    res.status(500).json({ error: `Failed to set doctor status to ${targetStatus}.`, details: error.message });
  }
};

exports.approveDoctor = (req, res) => updateDoctorStatus(req, res, 'approved');
exports.rejectDoctor = (req, res) => updateDoctorStatus(req, res, 'rejected');
exports.suspendDoctor = (req, res) => updateDoctorStatus(req, res, 'suspended');

exports.suspendUser = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid user ID format.' });
    }

    const user = await User.findById(id).select('-password');
    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }
    if (user.role === 'admin') {
      return res.status(403).json({ error: 'Admin account cannot be suspended.' });
    }

    const updates = {
      accountStatus: 'suspended',
      reviewedBy: req.user._id,
      reviewedAt: new Date()
    };
    if (user.role === 'doctor') {
      updates.verificationStatus = 'suspended';
      updates.isVerified = false;
    }

    const updated = await User.findByIdAndUpdate(id, { $set: updates }, { new: true }).select('-password');
    res.json({ message: 'User account suspended.', user: sanitizeUser(updated) });
  } catch (error) {
    res.status(500).json({ error: 'Failed to suspend user.', details: error.message });
  }
};

exports.activateUser = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: 'Invalid user ID format.' });
    }

    const user = await User.findById(id).select('-password');
    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }

    const updates = {
      accountStatus: 'active',
      reviewedBy: req.user._id,
      reviewedAt: new Date()
    };
    if (user.role === 'doctor') {
      updates.verificationStatus = 'approved';
      updates.isVerified = true;
    }

    const updated = await User.findByIdAndUpdate(id, { $set: updates }, { new: true }).select('-password');
    res.json({ message: 'User account activated.', user: sanitizeUser(updated) });
  } catch (error) {
    res.status(500).json({ error: 'Failed to activate user.', details: error.message });
  }
};

exports.getAllCases = async (_req, res) => {
  try {
    const cases = await SymptomReport.find({}).sort({ createdAt: -1 });
    const doctorIds = [
      ...new Set(cases.map((c) => (c.assignedDoctor ? c.assignedDoctor.toString() : null)).filter(Boolean))
    ];
    const doctors = doctorIds.length
      ? await User.find({ _id: { $in: doctorIds } }).select('name specialization')
      : [];

    const doctorMap = {};
    for (const doc of doctors) {
      doctorMap[doc._id.toString()] = {
        _id: doc._id,
        name: doc.name,
        specialization: doc.specialization || null
      };
    }

    const formatted = cases.map((c) => {
      const plain = typeof c.toObject === 'function' ? c.toObject() : { ...c };
      plain.status = normalizeCaseStatus(plain.status);
      const docId = plain.assignedDoctor ? plain.assignedDoctor.toString() : null;
      return {
        ...plain,
        assignedDoctorInfo: docId ? doctorMap[docId] || null : null
      };
    });

    res.json(formatted);
  } catch (error) {
    res.status(500).json({ error: 'Failed to load medical cases.', details: error.message });
  }
};

exports.getEmergencies = async (_req, res) => {
  try {
    const emergencies = await Emergency.find({}).sort({ createdAt: -1 });
    res.json(emergencies);
  } catch (error) {
    res.status(500).json({ error: 'Failed to load emergency logs.', details: error.message });
  }
};
