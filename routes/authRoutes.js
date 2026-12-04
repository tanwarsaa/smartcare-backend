const express = require('express');
const router = express.Router();
const {
  uploadDoctorDocsMiddleware,
  registerUser,
  loginUser,
  getMe
} = require('../controllers/authController');
const { protect } = require('../middlewares/authMiddleware');

router.post('/register', uploadDoctorDocsMiddleware, registerUser);
router.post('/login', loginUser);
router.get('/me', protect, getMe);

module.exports = router;
