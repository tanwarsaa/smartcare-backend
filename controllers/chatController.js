const mongoose = require('mongoose');
const SymptomReport = require('../models/SymptomReport');
const ChatMessage = require('../models/ChatMessage');
const { canUserAccessAssignedInteraction } = require('../utils/caseHelpers');

exports.getChatHistory = async (req, res) => {
  try {
    const { caseId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(caseId)) {
      return res.status(400).json({ error: 'Invalid case ID format.' });
    }

    const report = await SymptomReport.findById(caseId);
    if (!report) {
      return res.status(404).json({ error: 'Case not found.' });
    }

    const access = canUserAccessAssignedInteraction(req.user, report);
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.error });
    }

    const messages = await ChatMessage.find({ caseId }).sort({ createdAt: 1 });
    res.status(200).json(messages);
  } catch (error) {
    res.status(500).json({ error: 'Failed to load chat history.', details: error.message });
  }
};

exports.sendMessage = async (req, res) => {
  try {
    const { caseId } = req.params;
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';

    if (!mongoose.Types.ObjectId.isValid(caseId)) {
      return res.status(400).json({ error: 'Invalid case ID format.' });
    }
    if (!text) {
      return res.status(400).json({ error: 'Message text cannot be empty.' });
    }
    if (text.length > 2000) {
      return res.status(400).json({ error: 'Message exceeds 2000 character limit.' });
    }

    const report = await SymptomReport.findById(caseId);
    if (!report) {
      return res.status(404).json({ error: 'Case not found.' });
    }

    const access = canUserAccessAssignedInteraction(req.user, report);
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.error });
    }

    const message = await ChatMessage.create({
      caseId,
      senderId: req.user._id,
      senderRole: req.user.role,
      senderName: req.user.name,
      text
    });

    const io = req.app.get('io');
    if (io) {
      io.to(`case:${caseId}`).emit('receive_message', message);
    }

    res.status(201).json(message);
  } catch (error) {
    res.status(500).json({ error: 'Failed to send message.', details: error.message });
  }
};
