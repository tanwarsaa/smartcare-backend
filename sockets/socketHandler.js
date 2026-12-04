const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const SymptomReport = require('../models/SymptomReport');
const ChatMessage = require('../models/ChatMessage');
const Emergency = require('../models/Emergency');
const connectDB = require('../config/db');
const { canUserAccessAssignedInteraction } = require('../utils/caseHelpers');
const { isDoctorVerified } = require('../middlewares/authMiddleware');

const socketHandler = (io) => {
  // Authenticate Socket.IO connections when a JWT token is provided
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token) {
        socket.user = null;
        return next();
      }
      const decoded = jwt.verify(token, process.env.JWT_SECRET || "JWT_SECRET_KEY");
      const user = await User.findById(decoded.id).select('-password');
      if (!user) {
        return next(new Error('Not authorized'));
      }
      if (user.accountStatus === 'suspended' || user.verificationStatus === 'suspended') {
        return next(new Error('Account suspended'));
      }
      if (user.role === 'doctor' && !isDoctorVerified(user)) {
        return next(new Error('Doctor account is not verified'));
      }
      socket.user = {
        id: user._id.toString(),
        _id: user._id,
        role: user.role,
        name: user.name,
        specialization: user.specialization || null,
        verificationStatus: user.verificationStatus || 'approved',
        isVerified: user.role === 'doctor' ? Boolean(user.isVerified) : true,
        accountStatus: user.accountStatus || 'active'
      };
      next();
    } catch (err) {
      next(new Error('Invalid authentication token'));
    }
  });

  io.on('connection', (socket) => {
    console.log(`🔌 Connected to WebSockets: ${socket.id}`);

    if (socket.user) {
      socket.join(`user:${socket.user.id}`);
      if (socket.user.role === 'doctor') {
        socket.join('role:doctor');
      } else if (socket.user.role === 'admin') {
        socket.join('role:admin');
      }
    }

    // --- 1. Real-time Case-Scoped Patient-Doctor Chat ---
    socket.on('join_chat', async (caseId, ack) => {
      try {
        if (!socket.user) {
          const error = 'Authentication required for chat.';
          socket.emit('chat_error', { error });
          return ack?.({ ok: false, error });
        }
        if (!mongoose.Types.ObjectId.isValid(caseId)) {
          const error = 'Invalid case ID.';
          socket.emit('chat_error', { error });
          return ack?.({ ok: false, error });
        }

        const report = await SymptomReport.findById(caseId);
        if (!report) {
          const error = 'Case not found.';
          socket.emit('chat_error', { error });
          return ack?.({ ok: false, error });
        }

        const access = canUserAccessAssignedInteraction(socket.user, report);
        if (!access.allowed) {
          socket.emit('chat_error', { error: access.error });
          return ack?.({ ok: false, error: access.error });
        }

        socket.join(`case:${caseId}`);
        ack?.({ ok: true });
      } catch (err) {
        const error = 'Failed to join chat room.';
        socket.emit('chat_error', { error });
        ack?.({ ok: false, error });
      }
    });

    socket.on('send_message', async (data, ack) => {
      try {
        const caseId = data?.caseId || data?.roomId;
        const text = typeof data?.text === 'string' ? data.text.trim() : '';

        if (!socket.user) {
          const error = 'Authentication required to send messages.';
          socket.emit('chat_error', { error });
          return ack?.({ ok: false, error });
        }
        if (!mongoose.Types.ObjectId.isValid(caseId)) {
          const error = 'Invalid case ID.';
          socket.emit('chat_error', { error });
          return ack?.({ ok: false, error });
        }
        if (!text || text.length > 2000) {
          const error = 'Message must be between 1 and 2000 characters.';
          socket.emit('chat_error', { error });
          return ack?.({ ok: false, error });
        }

        const report = await SymptomReport.findById(caseId);
        if (!report) {
          const error = 'Case not found.';
          socket.emit('chat_error', { error });
          return ack?.({ ok: false, error });
        }

        const access = canUserAccessAssignedInteraction(socket.user, report);
        if (!access.allowed) {
          socket.emit('chat_error', { error: access.error });
          return ack?.({ ok: false, error: access.error });
        }

        const saved = await ChatMessage.create({
          caseId,
          senderId: socket.user._id,
          senderRole: socket.user.role,
          senderName: socket.user.name,
          text
        });

        io.to(`case:${caseId}`).emit('receive_message', saved);
        ack?.({ ok: true, message: saved });
      } catch (err) {
        const error = 'Failed to send message.';
        socket.emit('chat_error', { error });
        ack?.({ ok: false, error });
      }
    });

    // --- 2. WebRTC Video Call Signaling ---
    socket.on('join_video_room', (roomId) => {
      socket.join(roomId);
      socket.to(roomId).emit('user_joined', socket.id);
    });

    socket.on('video_offer', (data) => {
      socket.to(data.roomId).emit('video_offer', data.offer);
    });

    socket.on('video_answer', (data) => {
      socket.to(data.roomId).emit('video_answer', data.answer);
    });

    socket.on('ice_candidate', (data) => {
      socket.to(data.roomId).emit('ice_candidate', data.candidate);
    });

    // --- 3. Emergency SOS Broadcast ---
    socket.on('trigger_emergency', async (data) => {
      const alertPayload = {
        patientId: socket.user?._id || null,
        name: socket.user?.name || data?.name || 'Patient',
        location: data?.location || 'Live Patient Portal',
        time: new Date().toLocaleTimeString()
      };
      try {
        if (connectDB.isStorageReady()) {
          await Emergency.create({
            patientId: alertPayload.patientId,
            patientName: alertPayload.name,
            location: alertPayload.location,
            status: 'Pending'
          });
        }
      } catch (_err) {
        // Do not fail real-time SOS broadcast if persistence fails
      }
      io.to('role:doctor').to('role:admin').emit('admin_emergency_alert', alertPayload);
    });

    socket.on('disconnect', () => {
      console.log(`🔌 User disconnected: ${socket.id}`);
    });
  });
};

module.exports = socketHandler;
