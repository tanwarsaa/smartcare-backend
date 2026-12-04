const express = require('express');
const router = express.Router();
const { getChatHistory, sendMessage } = require('../controllers/chatController');
const { protect, authorizeRoles } = require('../middlewares/authMiddleware');

router.get('/:caseId', protect, authorizeRoles('patient', 'doctor'), getChatHistory);
router.post('/:caseId', protect, authorizeRoles('patient', 'doctor'), sendMessage);

module.exports = router;
