const express = require('express');
const router = express.Router();
const {
  generatePrescriptionPDF,
  downloadStoredPrescriptionPDF
} = require('../controllers/prescriptionController');
const { protect, authorizeRoles } = require('../middlewares/authMiddleware');

router.post('/download', protect, authorizeRoles('doctor', 'admin'), generatePrescriptionPDF);
router.get('/:prescriptionId/pdf', protect, authorizeRoles('patient', 'doctor', 'admin'), downloadStoredPrescriptionPDF);

module.exports = router;
