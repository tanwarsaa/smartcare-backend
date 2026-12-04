const mongoose = require('mongoose');
const SymptomReport = require('../models/SymptomReport');
const Prescription = require('../models/Prescription');
const MedicalFile = require('../models/MedicalFile');
const User = require('../models/User');
const {
  SPECIALIZATIONS,
  normalizeSpecialization,
  canonicalizeSpecialization,
  specializationsMatch,
  inferSpecialization
} = require('../utils/specialization');
const {
  ACTIVE_DB_STATUSES,
  PENDING_DB_STATUSES,
  normalizeCaseStatus,
  canUserAccessCase,
  emitCaseUpdated
} = require('../utils/caseHelpers');

const ALLOWED_DOCTOR_STATUS_TRANSITIONS = new Set(['Assigned', 'In Progress', 'Completed']);

const formatCaseWithNormalizedStatus = (doc) => {
  const plain = doc && typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  plain.status = normalizeCaseStatus(plain.status);
  return plain;
};

/**
 * Fetch assigned (active) and available pending cases scoped strictly to the authenticated doctor.
 */
const fetchScopedDoctorQueues = async (user) => {
  if (user.role === 'admin') {
    const [assignedRaw, availableRaw] = await Promise.all([
      SymptomReport.find({ status: { $in: ACTIVE_DB_STATUSES }, assignedDoctor: { $ne: null } }).sort({ createdAt: -1 }),
      SymptomReport.find({
        status: { $in: PENDING_DB_STATUSES },
        $or: [{ assignedDoctor: null }, { assignedDoctor: { $exists: false } }]
      }).sort({ createdAt: -1 })
    ]);
    return {
      assignedCases: assignedRaw.map(formatCaseWithNormalizedStatus),
      availableCases: availableRaw.map(formatCaseWithNormalizedStatus),
      doctorSpecialization: 'Admin'
    };
  }

  const assignedRaw = await SymptomReport.find({
    status: { $in: ACTIVE_DB_STATUSES },
    assignedDoctor: user._id
  }).sort({ createdAt: -1 });

  let availableCases = [];
  if (normalizeSpecialization(user.specialization)) {
    const unassignedPending = await SymptomReport.find({
      status: { $in: PENDING_DB_STATUSES },
      $or: [{ assignedDoctor: null }, { assignedDoctor: { $exists: false } }]
    }).sort({ createdAt: -1 });

    availableCases = unassignedPending
      .filter((report) => specializationsMatch(user.specialization, report.specialization))
      .map(formatCaseWithNormalizedStatus);
  }

  return {
    assignedCases: assignedRaw.map(formatCaseWithNormalizedStatus),
    availableCases,
    doctorSpecialization: user.specialization || null
  };
};

exports.checkSymptoms = async (req, res) => {
  const { symptoms } = req.body;

  if (!symptoms || typeof symptoms !== 'string' || !symptoms.trim()) {
    return res.status(400).json({ error: "Symptoms fields cannot be empty" });
  }

  try {
    const apiKey = process.env.GEMINI_API_KEY.trim();
    const url = `https://generativelanguage.googleapis.com/v1/models/gemini-2.5-flash:generateContent?key=${apiKey}`;

    const prompt = `A patient has described these health symptoms: "${symptoms}". 
    Act as an expert medical assistant. Analyze structural issues and respond strictly in a valid JSON format. 
    Do not include any markdown fences or extra explanations. 
    The JSON structure must be exactly: 
    {
      "condition": "Likely Medical Condition Name",
      "urgency": "Low or Medium or High",
      "specialization": "One of: ${SPECIALIZATIONS.join(', ')}",
      "suggestion": "Professional medical advice and next actions"
    }`;

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }]
      })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error?.message || `HTTP error! status: ${response.status}`);
    }

    let responseText = data.candidates[0].content.parts[0].text.trim();
    responseText = responseText.replace(/```json/g, "").replace(/```/g, "").trim();
    const parsedData = JSON.parse(responseText);

    const patientId = req.user._id || req.user.id;
    const patientName = req.user.name || "Patient";
    const specialization =
      canonicalizeSpecialization(parsedData.specialization) ||
      inferSpecialization(parsedData.condition, symptoms);

    const newReport = new SymptomReport({
      patientId,
      patientName,
      rawSymptoms: symptoms.trim(),
      aiCondition: parsedData.condition,
      urgency: parsedData.urgency || "Medium",
      suggestion: parsedData.suggestion,
      specialization,
      assignedDoctor: null,
      status: 'Pending'
    });

    await newReport.save();

    const io = req.app.get('io');
    if (io) {
      io.emit('new_triage_added', { reportId: newReport._id.toString() });
    }

    res.json({
      ...parsedData,
      specialization,
      assignedDoctor: newReport.assignedDoctor,
      status: 'Pending',
      reportId: newReport._id
    });
  } catch (error) {
    console.error("CRITICAL AI PIPELINE ERROR:", error.message);
    res.status(500).json({
      error: "AI Engine busy. Real-time diagnostic protocol failed.",
      details: error.message
    });
  }
};

exports.getDoctorQueue = async (req, res) => {
  try {
    const queues = await fetchScopedDoctorQueues(req.user);
    res.status(200).json(queues);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch triage queue", details: error.message });
  }
};

exports.getAssignedCases = async (req, res) => {
  try {
    const { assignedCases } = await fetchScopedDoctorQueues(req.user);
    res.status(200).json(assignedCases);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch assigned cases", details: error.message });
  }
};

exports.getAvailableCases = async (req, res) => {
  try {
    const { availableCases } = await fetchScopedDoctorQueues(req.user);
    res.status(200).json(availableCases);
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch available cases", details: error.message });
  }
};

exports.getCaseById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid case ID format." });
    }

    const report = await SymptomReport.findById(id);
    if (!report) {
      return res.status(404).json({ error: "Case not found." });
    }

    const access = canUserAccessCase(req.user, report);
    if (!access.allowed) {
      return res.status(access.status).json({ error: access.error });
    }

    res.status(200).json(formatCaseWithNormalizedStatus(report));
  } catch (error) {
    res.status(500).json({ error: "Failed to fetch case", details: error.message });
  }
};

exports.claimCase = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid case ID format." });
    }

    const report = await SymptomReport.findById(id);
    if (!report) {
      return res.status(404).json({ error: "Case not found." });
    }

    if (report.assignedDoctor) {
      if (report.assignedDoctor.toString() === req.user.id) {
        return res.status(200).json({
          message: "Case is already assigned to you.",
          case: formatCaseWithNormalizedStatus(report)
        });
      }
      return res.status(403).json({ error: "Access denied. This case is already assigned to another doctor." });
    }

    if (!specializationsMatch(req.user.specialization, report.specialization)) {
      return res.status(403).json({
        error: "Access denied. This case does not match your medical specialization."
      });
    }

    if (normalizeCaseStatus(report.status) === 'Completed') {
      return res.status(400).json({ error: "This case has already been completed." });
    }

    const claimed = await SymptomReport.findOneAndUpdate(
      {
        _id: id,
        status: { $in: PENDING_DB_STATUSES },
        $or: [{ assignedDoctor: null }, { assignedDoctor: { $exists: false } }]
      },
      { $set: { assignedDoctor: req.user._id, status: 'Assigned', updatedAt: new Date() } },
      { new: true }
    );

    if (!claimed) {
      return res.status(409).json({ error: "Case was already claimed by another doctor." });
    }

    emitCaseUpdated(req.app.get('io'), claimed);

    res.status(200).json({
      message: "Case assigned to you.",
      case: formatCaseWithNormalizedStatus(claimed)
    });
  } catch (error) {
    res.status(500).json({ error: "Failed to claim case", details: error.message });
  }
};

exports.updateCaseStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const requestedStatus = normalizeCaseStatus(req.body?.status);

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid case ID format." });
    }

    if (!req.body?.status || !ALLOWED_DOCTOR_STATUS_TRANSITIONS.has(requestedStatus)) {
      return res.status(400).json({
        error: "Invalid status. Allowed values for assigned cases: Assigned, In Progress, Completed."
      });
    }

    const report = await SymptomReport.findById(id);
    if (!report) {
      return res.status(404).json({ error: "Case not found." });
    }

    if (req.user.role === 'doctor') {
      if (!report.assignedDoctor || report.assignedDoctor.toString() !== req.user.id) {
        return res.status(403).json({
          error: "Access denied. You can only update status for cases assigned to you."
        });
      }
    }

    const updated = await SymptomReport.findByIdAndUpdate(
      id,
      { $set: { status: requestedStatus, updatedAt: new Date() } },
      { new: true }
    );

    emitCaseUpdated(req.app.get('io'), updated);

    res.status(200).json({
      message: `Case status updated to ${requestedStatus}.`,
      case: formatCaseWithNormalizedStatus(updated)
    });
  } catch (error) {
    res.status(500).json({ error: "Failed to update case status.", details: error.message });
  }
};

exports.getMedicalHistory = async (req, res) => {
  try {
    let query = {};
    if (req.user.role === 'patient') {
      query = { patientId: req.user._id };
    } else if (req.user.role === 'doctor') {
      query = { assignedDoctor: req.user._id };
    }

    const cases = await SymptomReport.find(query).sort({ createdAt: -1 });
    if (!cases.length) {
      return res.status(200).json([]);
    }

    const caseIds = cases.map((c) => c._id);
    const doctorIds = [
      ...new Set(
        cases
          .map((c) => (c.assignedDoctor ? c.assignedDoctor.toString() : null))
          .filter(Boolean)
      )
    ];

    const [prescriptions, files, doctors] = await Promise.all([
      Prescription.find({ caseId: { $in: caseIds } }).sort({ createdAt: -1 }),
      MedicalFile.find({ caseId: { $in: caseIds } }).sort({ uploadedAt: -1 }),
      doctorIds.length ? User.find({ _id: { $in: doctorIds } }).select('name specialization') : []
    ]);

    const doctorMap = {};
    for (const doc of doctors) {
      doctorMap[doc._id.toString()] = {
        _id: doc._id,
        name: doc.name,
        specialization: doc.specialization || null
      };
    }

    const prescriptionsByCase = {};
    for (const rx of prescriptions) {
      const key = rx.caseId ? rx.caseId.toString() : '';
      if (!key) continue;
      if (!prescriptionsByCase[key]) prescriptionsByCase[key] = [];
      prescriptionsByCase[key].push(rx);
    }

    const filesByCase = {};
    for (const f of files) {
      const key = f.caseId ? f.caseId.toString() : '';
      if (!key) continue;
      if (!filesByCase[key]) filesByCase[key] = [];
      filesByCase[key].push({
        _id: f._id,
        caseId: f.caseId,
        originalName: f.originalName,
        mimeType: f.mimeType,
        size: f.size,
        description: f.description,
        uploadedAt: f.uploadedAt
      });
    }

    const history = cases.map((c) => {
      const plain = formatCaseWithNormalizedStatus(c);
      const idStr = plain._id.toString();
      const docIdStr = plain.assignedDoctor ? plain.assignedDoctor.toString() : null;
      return {
        ...plain,
        assignedDoctorInfo: docIdStr ? doctorMap[docIdStr] || null : null,
        prescriptions: prescriptionsByCase[idStr] || [],
        reports: filesByCase[idStr] || []
      };
    });

    res.status(200).json(history);
  } catch (error) {
    res.status(500).json({ error: "Failed to load medical history.", details: error.message });
  }
};

exports.canUserAccessCase = canUserAccessCase;
