const mongoose = require('mongoose');
const PDFDocument = require('pdfkit');
const SymptomReport = require('../models/SymptomReport');
const Prescription = require('../models/Prescription');
const User = require('../models/User');
const { specializationsMatch } = require('../utils/specialization');
const { emitCaseUpdated } = require('../utils/caseHelpers');

const streamPrescriptionPdf = (res, {
  referenceId,
  patientName,
  doctorName,
  doctorSpecialization,
  medicines,
  instructions,
  date
}) => {
  const doc = new PDFDocument({ margin: 50 });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename=prescription_${referenceId}.pdf`);

  doc.pipe(res);

  doc.fillColor('#007bff').fontSize(24).text('SMARTCARE', { align: 'center' });
  doc.fillColor('#333333').fontSize(10).text('Digital Health Passport & Prescription', { align: 'center' });
  doc.moveDown(2);

  doc.strokeColor('#aaaaaa').moveTo(50, doc.y).lineTo(550, doc.y).stroke();
  doc.moveDown(2);

  doc.fontSize(14).fillColor('#111111').text(`Case Reference: ${referenceId}`);
  doc.text(`Patient: ${patientName || 'Patient'}`);
  doc.text(`Attending Doctor: Dr. ${doctorName || 'Doctor'}${doctorSpecialization ? ` (${doctorSpecialization})` : ''}`);
  doc.text(`Generated Date: ${new Date(date || Date.now()).toLocaleDateString()}`);
  doc.moveDown(2);

  doc.fontSize(16).fillColor('#007bff').text('Rx (Medicines Directed):');
  doc.fontSize(12).fillColor('#333333').text(medicines || "No special dosage provided.");
  doc.moveDown(1.5);

  doc.fontSize(16).fillColor('#007bff').text('Special Clinical Instructions:');
  doc.fontSize(12).fillColor('#333333').text(instructions || "Rest and schedule normal follow-up.");

  doc.moveDown(4);
  doc.strokeColor('#dddddd').moveTo(50, doc.y).lineTo(550, doc.y).stroke();
  doc.moveDown(1);
  doc.fontSize(10).fillColor('#999999').text('This is an automated encrypted digital document. Signature not required.', { align: 'center' });

  doc.end();
};

exports.generatePrescriptionPDF = async (req, res) => {
  try {
    const { appointmentId, medicines, instructions } = req.body;

    if (!appointmentId || !mongoose.Types.ObjectId.isValid(appointmentId)) {
      return res.status(400).json({ error: "Valid case ID (appointmentId) is required." });
    }

    const report = await SymptomReport.findById(appointmentId);
    if (!report) {
      return res.status(404).json({ error: "Case not found." });
    }

    // Strict RBAC & ownership check before modifying state or streaming PDF
    if (req.user.role === 'doctor') {
      if (!report.assignedDoctor) {
        if (!specializationsMatch(req.user.specialization, report.specialization)) {
          return res.status(403).json({
            error: "Access denied. This case does not match your specialization."
          });
        }
        return res.status(403).json({
          error: "Access denied. Please accept this available case before issuing a prescription."
        });
      }

      if (report.assignedDoctor.toString() !== req.user.id) {
        return res.status(403).json({
          error: "Access denied. You cannot prescribe for a case assigned to another doctor."
        });
      }
    }

    await Prescription.create({
      caseId: report._id,
      patientId: report.patientId,
      doctorId: req.user._id,
      medicines: medicines || "No special dosage provided.",
      instructions: instructions || "Rest and schedule normal follow-up."
    });

    const updated = await SymptomReport.findByIdAndUpdate(
      appointmentId,
      { $set: { status: 'Completed', updatedAt: new Date() } },
      { new: true }
    );

    emitCaseUpdated(req.app.get('io'), updated || report);

    streamPrescriptionPdf(res, {
      referenceId: appointmentId,
      patientName: report.patientName,
      doctorName: req.user.name,
      doctorSpecialization: req.user.specialization,
      medicines,
      instructions
    });
  } catch (error) {
    console.error("Prescription Error Detailed:", error);
    if (!res.headersSent) {
      res.status(500).json({ error: "PDF structural engine failed", details: error.message });
    }
  }
};

exports.downloadStoredPrescriptionPDF = async (req, res) => {
  try {
    const { prescriptionId } = req.params;
    if (!mongoose.Types.ObjectId.isValid(prescriptionId)) {
      return res.status(400).json({ error: "Invalid prescription ID format." });
    }

    const prescription = await Prescription.findById(prescriptionId);
    if (!prescription) {
      return res.status(404).json({ error: "Prescription not found." });
    }

    if (req.user.role === 'patient' && prescription.patientId.toString() !== req.user.id) {
      return res.status(403).json({ error: "Access denied. You can only download your own prescriptions." });
    }
    if (req.user.role === 'doctor' && prescription.doctorId.toString() !== req.user.id) {
      return res.status(403).json({ error: "Access denied. You can only download prescriptions you issued." });
    }

    const [report, doctor] = await Promise.all([
      prescription.caseId ? SymptomReport.findById(prescription.caseId) : null,
      User.findById(prescription.doctorId).select('name specialization')
    ]);

    streamPrescriptionPdf(res, {
      referenceId: prescription.caseId ? prescription.caseId.toString() : prescription._id.toString(),
      patientName: report?.patientName || 'Patient',
      doctorName: doctor?.name || 'Doctor',
      doctorSpecialization: doctor?.specialization || null,
      medicines: prescription.medicines,
      instructions: prescription.instructions,
      date: prescription.createdAt
    });
  } catch (error) {
    if (!res.headersSent) {
      res.status(500).json({ error: "Failed to generate prescription PDF.", details: error.message });
    }
  }
};
