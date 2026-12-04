const { specializationsMatch } = require('./specialization');
const { isDoctorVerified } = require('../middlewares/authMiddleware');

const CASE_STATUSES = ['Pending', 'Assigned', 'In Progress', 'Completed'];
const ACTIVE_DB_STATUSES = ['Pending', 'Assigned', 'In Progress', 'pending'];
const PENDING_DB_STATUSES = ['Pending', 'pending'];

/**
 * Normalize legacy ('pending', 'treated') and canonical case status values.
 */
const normalizeCaseStatus = (status) => {
  if (!status || typeof status !== 'string') return 'Pending';
  const cleaned = status.trim().toLowerCase();
  if (cleaned === 'pending') return 'Pending';
  if (cleaned === 'assigned') return 'Assigned';
  if (cleaned === 'in progress' || cleaned === 'in_progress') return 'In Progress';
  if (cleaned === 'completed' || cleaned === 'treated') return 'Completed';
  return 'Pending';
};

/**
 * Check whether an authenticated user can view a case in queue or detail views.
 */
const canUserAccessCase = (user, report) => {
  if (!user || !report) return { allowed: false, status: 403, error: 'Access denied.' };

  if (user.role === 'admin') {
    return { allowed: true };
  }

  if (user.role === 'patient') {
    if (report.patientId && report.patientId.toString() === user.id) {
      return { allowed: true };
    }
    return { allowed: false, status: 403, error: 'Access denied. You can only view your own cases.' };
  }

  if (user.role === 'doctor') {
    if (!isDoctorVerified(user)) {
      return { allowed: false, status: 403, error: 'Access denied. Only verified doctors can access cases.' };
    }
    if (report.assignedDoctor) {
      const assignedId = report.assignedDoctor._id
        ? report.assignedDoctor._id.toString()
        : report.assignedDoctor.toString();
      if (assignedId === user.id) {
        return { allowed: true };
      }
      return { allowed: false, status: 403, error: 'Access denied. This case is assigned to another doctor.' };
    }

    if (specializationsMatch(user.specialization, report.specialization)) {
      return { allowed: true };
    }
    return { allowed: false, status: 403, error: 'Access denied. This case does not match your specialization.' };
  }

  return { allowed: false, status: 403, error: 'Access denied.' };
};

/**
 * Check whether a user can participate in real-time chat for a case.
 * Requires the case to have an assigned doctor, and restricts access to that patient or assigned doctor.
 */
const canUserAccessAssignedInteraction = (user, report) => {
  if (!user || !report) return { allowed: false, status: 403, error: 'Access denied.' };

  const assignedId = report.assignedDoctor
    ? (report.assignedDoctor._id ? report.assignedDoctor._id.toString() : report.assignedDoctor.toString())
    : null;

  if (!assignedId) {
    return { allowed: false, status: 403, error: 'Access denied. A doctor must be assigned to this case first.' };
  }

  if (user.role === 'patient') {
    if (report.patientId && report.patientId.toString() === user.id) {
      return { allowed: true };
    }
    return { allowed: false, status: 403, error: 'Access denied. You can only chat on your own cases.' };
  }

  if (user.role === 'doctor') {
    if (!isDoctorVerified(user)) {
      return { allowed: false, status: 403, error: 'Access denied. Only verified doctors can participate in case chat.' };
    }
    if (assignedId === user.id) {
      return { allowed: true };
    }
    return { allowed: false, status: 403, error: 'Access denied. This case is assigned to another doctor.' };
  }

  return { allowed: false, status: 403, error: 'Access denied.' };
};

/**
 * Check whether a user can view or download medical files attached to a case.
 * Patients can view/upload files on their own cases even while Pending; doctors only if assigned.
 */
const canUserAccessCaseFiles = (user, report) => {
  if (!user || !report) return { allowed: false, status: 403, error: 'Access denied.' };

  if (user.role === 'patient') {
    if (report.patientId && report.patientId.toString() === user.id) {
      return { allowed: true };
    }
    return { allowed: false, status: 403, error: 'Access denied. You can only access files for your own cases.' };
  }

  if (user.role === 'doctor') {
    if (!isDoctorVerified(user)) {
      return { allowed: false, status: 403, error: 'Access denied. Only verified doctors can access patient medical reports.' };
    }
    const assignedId = report.assignedDoctor
      ? (report.assignedDoctor._id ? report.assignedDoctor._id.toString() : report.assignedDoctor.toString())
      : null;
    if (assignedId && assignedId === user.id) {
      return { allowed: true };
    }
    return { allowed: false, status: 403, error: 'Access denied. Only the assigned doctor can access patient medical reports.' };
  }

  return { allowed: false, status: 403, error: 'Access denied.' };
};

/**
 * Emit a real-time case_updated event to the case room, patient room, and assigned doctor room.
 */
const emitCaseUpdated = (io, report) => {
  if (!io || !report) return;
  const payload = {
    caseId: report._id.toString(),
    status: normalizeCaseStatus(report.status),
    assignedDoctor: report.assignedDoctor ? report.assignedDoctor.toString() : null
  };
  io.to(`case:${payload.caseId}`).emit('case_updated', payload);
  if (report.patientId) {
    io.to(`user:${report.patientId.toString()}`).emit('case_updated', payload);
  }
  if (payload.assignedDoctor) {
    io.to(`user:${payload.assignedDoctor}`).emit('case_updated', payload);
  }
};

module.exports = {
  CASE_STATUSES,
  ACTIVE_DB_STATUSES,
  PENDING_DB_STATUSES,
  normalizeCaseStatus,
  canUserAccessCase,
  canUserAccessAssignedInteraction,
  canUserAccessCaseFiles,
  emitCaseUpdated
};
