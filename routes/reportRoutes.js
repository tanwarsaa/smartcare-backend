const express = require('express');
const router = express.Router();
const {
  authorizePatientUpload,
  uploadMiddleware,
  uploadMedicalReport,
  getCaseReports,
  downloadMedicalReport
} = require('../controllers/reportController');
const { protect, authorizeRoles } = require('../middlewares/authMiddleware');

router.post(
  '/:caseId/upload',
  protect,
  authorizeRoles('patient'),
  authorizePatientUpload,
  uploadMiddleware,
  uploadMedicalReport
);

router.get('/case/:caseId', protect, authorizeRoles('patient', 'doctor'), getCaseReports);
router.get('/file/:fileId', protect, authorizeRoles('patient', 'doctor'), downloadMedicalReport);

module.exports = router;
