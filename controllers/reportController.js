const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const mongoose = require('mongoose');
const SymptomReport = require('../models/SymptomReport');
const MedicalFile = require('../models/MedicalFile');
const { canUserAccessCaseFiles, emitCaseUpdated } = require('../utils/caseHelpers');

const UPLOAD_DIR = path.resolve(__dirname, '..', 'uploads', 'reports');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const ALLOWED_MIME_EXTENSIONS = {
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp'
};

const ALLOWED_EXTENSIONS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.webp']);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    cb(null, UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    const ext = ALLOWED_MIME_EXTENSIONS[file.mimetype] || path.extname(file.originalname).toLowerCase();
    cb(null, `${crypto.randomUUID()}${ext}`);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!ALLOWED_MIME_EXTENSIONS[file.mimetype] || !ALLOWED_EXTENSIONS.has(ext)) {
      return cb(new Error('Invalid file type. Only PDF, JPG, PNG, and WEBP files are allowed.'));
    }
    cb(null, true);
  }
});

/**
 * Verify patient owns the case BEFORE accepting the multipart file onto disk.
 */
exports.authorizePatientUpload = async (req, res, next) => {
  try {
    const { caseId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(caseId)) {
      return res.status(400).json({ error: 'Invalid case ID format.' });
    }

    const report = await SymptomReport.findById(caseId);
    if (!report) {
      return res.status(404).json({ error: 'Case not found.' });
    }

    if (report.patientId.toString() !== req.user.id) {
      return res.status(403).json({ error: 'Access denied. You can only upload reports to your own cases.' });
    }

    req.targetCase = report;
    next();
  } catch (error) {
    res.status(500).json({ error: 'Failed to verify upload permissions.', details: error.message });
  }
};

exports.uploadMiddleware = (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      const status = err.code === 'LIMIT_FILE_SIZE' ? 400 : 400;
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'File exceeds maximum allowed size of 10 MB.'
        : err.message;
      return res.status(status).json({ error: message });
    }
    next();
  });
};

exports.uploadMedicalReport = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded. Attach a PDF or image in the "file" field.' });
    }

    const description = typeof req.body?.description === 'string'
      ? req.body.description.trim().slice(0, 300)
      : '';

    const savedFile = await MedicalFile.create({
      caseId: req.targetCase._id,
      patientId: req.user._id,
      originalName: req.file.originalname,
      storedName: req.file.filename,
      mimeType: req.file.mimetype,
      size: req.file.size,
      description
    });

    emitCaseUpdated(req.app.get('io'), req.targetCase);

    res.status(201).json({
      _id: savedFile._id,
      caseId: savedFile.caseId,
      originalName: savedFile.originalName,
      mimeType: savedFile.mimeType,
      size: savedFile.size,
      description: savedFile.description,
      uploadedAt: savedFile.uploadedAt
    });
  } catch (error) {
    if (req.file?.path && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }
    res.status(500).json({ error: 'Failed to save medical report.', details: error.message });
  }
};

exports.getCaseReports = async (req, res) => {
  try {
    const { caseId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(caseId)) {
      return res.status(400).json({ error: 'Invalid case ID format.' });
    }

    const report = await SymptomReport.findById(caseId);
    if (!report) {
      return res.status(404).json({ error: 'Case not found.' });
    }

    const access = canUserAccessCaseFiles(req.user, report);
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.error });
    }

    const files = await MedicalFile.find({ caseId })
      .select('_id caseId patientId originalName mimeType size description uploadedAt')
      .sort({ uploadedAt: -1 });

    res.status(200).json(files);
  } catch (error) {
    res.status(500).json({ error: 'Failed to list medical reports.', details: error.message });
  }
};

exports.downloadMedicalReport = async (req, res) => {
  try {
    const { fileId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(fileId)) {
      return res.status(400).json({ error: 'Invalid file ID format.' });
    }

    const fileDoc = await MedicalFile.findById(fileId);
    if (!fileDoc) {
      return res.status(404).json({ error: 'Medical report file not found.' });
    }

    const caseDoc = await SymptomReport.findById(fileDoc.caseId);
    if (!caseDoc) {
      return res.status(404).json({ error: 'Associated case not found.' });
    }

    const access = canUserAccessCaseFiles(req.user, caseDoc);
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.error });
    }

    const resolvedPath = path.resolve(UPLOAD_DIR, fileDoc.storedName);
    if (!resolvedPath.startsWith(UPLOAD_DIR + path.sep) && resolvedPath !== UPLOAD_DIR) {
      return res.status(403).json({ error: 'Invalid file path.' });
    }
    if (!fs.existsSync(resolvedPath)) {
      return res.status(404).json({ error: 'File no longer exists on server.' });
    }

    const disposition = req.query.download === '1' ? 'attachment' : 'inline';
    const safeName = (fileDoc.originalName || 'report').replace(/["\r\n]/g, '');
    res.setHeader('Content-Type', fileDoc.mimeType);
    res.setHeader('Content-Disposition', `${disposition}; filename="${safeName}"`);
    res.sendFile(resolvedPath);
  } catch (error) {
    res.status(500).json({ error: 'Failed to retrieve medical report.', details: error.message });
  }
};

exports.UPLOAD_DIR = UPLOAD_DIR;
