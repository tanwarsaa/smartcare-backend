const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const generateToken = require('../utils/generateToken');
const { canonicalizeSpecialization } = require('../utils/specialization');
const {
  registerValidation,
  doctorApplicationFieldsValidation,
  loginValidation
} = require('../validations/authValidation');
const { verifyDoctorWithOfficialRegistry } = require('../services/registryVerificationService');

const DOCTOR_DOCS_DIR = path.resolve(__dirname, '..', 'uploads', 'doctor-docs');
fs.mkdirSync(DOCTOR_DOCS_DIR, { recursive: true });

const ALLOWED_DOC_MIMES = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp'
};

const ALLOWED_DOC_EXTENSIONS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp']);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(DOCTOR_DOCS_DIR, { recursive: true });
    cb(null, DOCTOR_DOCS_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = ALLOWED_DOC_MIMES[file.mimetype] || path.extname(file.originalname).toLowerCase();
    cb(null, `${crypto.randomUUID()}${ext}`);
  }
});

const doctorDocsUpload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024, files: 5 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_DOC_MIMES[file.mimetype] || !ALLOWED_DOC_EXTENSIONS.has(ext)) {
      return cb(new Error('Invalid document type. Only PDF, JPG, PNG, and WEBP files are allowed.'));
    }
    cb(null, true);
  }
});

const cleanupUploadedFiles = (files) => {
  if (!Array.isArray(files)) return;
  for (const file of files) {
    if (file?.path && fs.existsSync(file.path)) {
      try {
        fs.unlinkSync(file.path);
      } catch (_err) {
        // ignore cleanup failure
      }
    }
  }
};

exports.uploadDoctorDocsMiddleware = (req, res, next) => {
  const contentType = req.headers['content-type'] || '';
  if (!contentType.includes('multipart/form-data')) {
    return next();
  }
  doctorDocsUpload.array('supportingDocuments', 5)(req, res, (err) => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'Supporting document exceeds maximum allowed size of 10 MB.'
        : err.code === 'LIMIT_FILE_COUNT'
          ? 'Maximum of 5 supporting documents allowed.'
          : err.message;
      return res.status(400).json({ error: message });
    }
    next();
  });
};

exports.registerUser = async (req, res) => {
  try {
    const rawRole = typeof req.body?.role === 'string' ? req.body.role.trim().toLowerCase() : 'patient';

    if (rawRole === 'admin') {
      cleanupUploadedFiles(req.files);
      return res.status(403).json({
        error: "Admin registration is disabled on public signup."
      });
    }

    const parsed = registerValidation.safeParse({
      ...req.body,
      role: rawRole
    });

    if (!parsed.success) {
      cleanupUploadedFiles(req.files);
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || "Invalid registration details."
      });
    }

    const { name, email, password, role, specialization, medicalRegistrationNumber } = parsed.data;

    const userExists = await User.findOne({ email });
    if (userExists) {
      cleanupUploadedFiles(req.files);
      return res.status(400).json({ error: "User already exists" });
    }

    const userData = {
      name,
      email,
      password,
      role,
      accountStatus: 'active'
    };

    if (role === 'patient') {
      userData.verificationStatus = 'approved';
      userData.isVerified = true;
      userData.verificationMethod = 'not_applicable';
    } else if (role === 'doctor') {
      const docValidation = doctorApplicationFieldsValidation.safeParse({
        specialization: specialization || '',
        medicalRegistrationNumber: medicalRegistrationNumber || ''
      });

      if (!docValidation.success) {
        cleanupUploadedFiles(req.files);
        return res.status(400).json({
          error: docValidation.error.issues[0]?.message || "Specialization and medical registration number are required."
        });
      }

      if (!req.files || req.files.length === 0) {
        cleanupUploadedFiles(req.files);
        return res.status(400).json({
          error: "Supporting medical documents (license/degree/ID) are required for doctor registration."
        });
      }

      const canonicalSpec = canonicalizeSpecialization(docValidation.data.specialization);
      if (!canonicalSpec) {
        cleanupUploadedFiles(req.files);
        return res.status(400).json({ error: "Valid medical specialization is required." });
      }

      const normalizedRegNum = docValidation.data.medicalRegistrationNumber.trim();
      const duplicateReg = await User.findOne({
        role: 'doctor',
        medicalRegistrationNumber: normalizedRegNum,
        verificationStatus: { $ne: 'rejected' }
      });
      if (duplicateReg) {
        cleanupUploadedFiles(req.files);
        return res.status(400).json({
          error: "A doctor account with this medical registration number already exists."
        });
      }

      const registryResult = await verifyDoctorWithOfficialRegistry({
        name,
        medicalRegistrationNumber: normalizedRegNum,
        specialization: canonicalSpec
      });

      userData.specialization = canonicalSpec;
      userData.medicalRegistrationNumber = normalizedRegNum;
      userData.supportingDocuments = req.files.map((file) => ({
        originalName: file.originalname,
        storedName: file.filename,
        mimeType: file.mimetype,
        size: file.size
      }));
      userData.verificationStatus = registryResult.autoVerified ? 'approved' : 'pending';
      userData.isVerified = Boolean(registryResult.autoVerified);
      userData.verificationMethod = registryResult.autoVerified ? 'official_registry' : 'manual_admin';
      userData.registryVerification = {
        status: registryResult.status,
        registrySource: registryResult.registrySource,
        registryCode: registryResult.registryCode,
        matchedName: registryResult.matchedName,
        matchedCredential: registryResult.matchedCredential,
        details: registryResult.details,
        checkedAt: registryResult.checkedAt
      };
    }

    // Note: User.js model automatically hashes password via pre-save hook
    const user = await User.create(userData);

    const responseMessage = role === 'doctor'
      ? (user.isVerified
        ? "Doctor registration successful and verified through official registry."
        : "Doctor registration submitted! Your credentials are pending Admin approval.")
      : "Registration successful";

    res.status(201).json({
      message: responseMessage,
      userId: user._id,
      role: user.role,
      specialization: user.specialization || null,
      verificationStatus: user.verificationStatus,
      isVerified: user.isVerified,
      verificationMethod: user.verificationMethod,
      registryVerification: user.role === 'doctor' ? user.registryVerification : undefined
    });
  } catch (error) {
    cleanupUploadedFiles(req.files);
    res.status(500).json({ error: error.message });
  }
};

exports.loginUser = async (req, res) => {
  try {
    const parsed = loginValidation.safeParse(req.body || {});
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || "Email and password are required."
      });
    }

    const { email, password } = parsed.data;
    const user = await User.findOne({ email });

    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ error: "Invalid email or password" });
    }

    if (user.role === 'admin') {
      return res.status(403).json({
        error: "Administrators must sign in through the dedicated Admin Portal (/admin/login)."
      });
    }

    if (user.accountStatus === 'suspended' || user.verificationStatus === 'suspended') {
      return res.status(403).json({
        error: "Your account has been suspended by an administrator.",
        accountStatus: 'suspended'
      });
    }

    if (user.role === 'doctor') {
      if (user.verificationStatus === 'rejected') {
        return res.status(403).json({
          error: user.reviewNotes
            ? `Your doctor application was rejected: ${user.reviewNotes}`
            : "Your doctor verification application was rejected.",
          verificationStatus: 'rejected',
          reviewNotes: user.reviewNotes || ''
        });
      }
      if (user.verificationStatus !== 'approved' || !user.isVerified) {
        return res.status(403).json({
          error: "Your doctor account is pending Admin verification. Access is restricted until verified.",
          verificationStatus: user.verificationStatus || 'pending'
        });
      }
    }

    const token = generateToken(
      user._id,
      user.role,
      user.name,
      user.specialization || null
    );
    res.json({
      token,
      id: user._id,
      role: user.role,
      name: user.name,
      email: user.email,
      specialization: user.specialization || null,
      verificationStatus: user.verificationStatus || 'approved',
      isVerified: user.role === 'doctor' ? Boolean(user.isVerified) : true
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getMe = async (req, res) => {
  res.json({
    id: req.user.id,
    name: req.user.name,
    email: req.user.email || null,
    role: req.user.role,
    specialization: req.user.specialization || null,
    verificationStatus: req.user.verificationStatus || 'approved',
    isVerified: req.user.isVerified,
    accountStatus: req.user.accountStatus || 'active'
  });
};

exports.DOCTOR_DOCS_DIR = DOCTOR_DOCS_DIR;
