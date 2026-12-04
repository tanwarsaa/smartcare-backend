const express = require('express');
const router = express.Router();
const {
  createAppointment,
  getAppointmentsForUser,
  getAppointmentById
} = require('../controllers/appointmentController');
const { protect, authorizeRoles } = require('../middlewares/authMiddleware');

// Secure Endpoints
router.post('/', protect, authorizeRoles('patient'), createAppointment);
router.get('/', protect, authorizeRoles('patient', 'doctor', 'admin'), getAppointmentsForUser);
router.get('/:id', protect, authorizeRoles('patient', 'doctor', 'admin'), getAppointmentById);

module.exports = router;
