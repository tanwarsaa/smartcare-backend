const express = require('express');
const router = express.Router();
const {
  getSetupStatus,
  setupFirstAdmin,
  loginAdmin,
  getDashboardStats,
  getUsers,
  getPendingDoctors,
  getDoctorDocument,
  reverifyDoctorRegistry,
  approveDoctor,
  rejectDoctor,
  suspendDoctor,
  suspendUser,
  activateUser,
  getAllCases,
  getEmergencies
} = require('../controllers/adminController');
const { protect, authorizeRoles } = require('../middlewares/authMiddleware');

// Public Admin Setup (permanently locked after first Admin creation) & Separate Admin Login
router.get('/setup-status', getSetupStatus);
router.post('/setup', setupFirstAdmin);
router.post('/login', loginAdmin);

// Admin-Only Protected Endpoints
router.use(protect, authorizeRoles('admin'));

router.get('/stats', getDashboardStats);
router.get('/users', getUsers);
router.get('/doctors/pending', getPendingDoctors);
router.get('/doctors/:id/documents/:docId', getDoctorDocument);
router.post('/doctors/:id/verify-registry', reverifyDoctorRegistry);
router.patch('/doctors/:id/approve', approveDoctor);
router.patch('/doctors/:id/reject', rejectDoctor);
router.patch('/doctors/:id/suspend', suspendDoctor);
router.patch('/users/:id/suspend', suspendUser);
router.patch('/users/:id/activate', activateUser);
router.get('/cases', getAllCases);
router.get('/emergencies', getEmergencies);

module.exports = router;
