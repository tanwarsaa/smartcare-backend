const express = require('express');
const router = express.Router();
const {
  checkSymptoms,
  getDoctorQueue,
  getAssignedCases,
  getAvailableCases,
  getCaseById,
  claimCase,
  updateCaseStatus,
  getMedicalHistory
} = require('../controllers/aiController');
const { protect, authorizeRoles } = require('../middlewares/authMiddleware');

// Patient Route
router.post('/symptom-check', protect, authorizeRoles('patient', 'admin'), checkSymptoms);

// Shared Medical History (strictly scoped to patient or assigned doctor)
router.get('/medical-history', protect, authorizeRoles('patient', 'doctor', 'admin'), getMedicalHistory);

// Doctor / Admin Case Visibility & Status Routes
router.get('/doctor-queue', protect, authorizeRoles('doctor', 'admin'), getDoctorQueue);
router.get('/cases/assigned', protect, authorizeRoles('doctor', 'admin'), getAssignedCases);
router.get('/cases/available', protect, authorizeRoles('doctor', 'admin'), getAvailableCases);
router.get('/cases/:id', protect, authorizeRoles('doctor', 'patient', 'admin'), getCaseById);
router.post('/cases/:id/claim', protect, authorizeRoles('doctor'), claimCase);
router.patch('/cases/:id/status', protect, authorizeRoles('doctor', 'admin'), updateCaseStatus);
router.put('/cases/:id/status', protect, authorizeRoles('doctor', 'admin'), updateCaseStatus);

module.exports = router;
