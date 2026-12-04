const mongoose = require('mongoose');

const MedicalFileSchema = new mongoose.Schema({
  caseId: { type: mongoose.Schema.Types.ObjectId, ref: 'SymptomReport', required: true, index: true },
  patientId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  originalName: { type: String, required: true },
  storedName: { type: String, required: true },
  mimeType: { type: String, required: true },
  size: { type: Number, required: true },
  description: { type: String, trim: true, default: '' },
  uploadedAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('MedicalFile', MedicalFileSchema);
