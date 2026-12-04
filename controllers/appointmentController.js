const mongoose = require('mongoose');
const Appointment = require('../models/Appointment');
const User = require('../models/User');
const { isDoctorVerified } = require('../middlewares/authMiddleware');

exports.createAppointment = async (req, res) => {
  try {
    const { doctorId, doctor, date } = req.body;
    const assignedDoctor = doctor || doctorId;
    if (!assignedDoctor || !mongoose.Types.ObjectId.isValid(assignedDoctor)) {
      return res.status(400).json({ error: "Valid doctor ID is required." });
    }

    const doctorUser = await User.findById(assignedDoctor).select('-password');
    if (!doctorUser || doctorUser.role !== 'doctor' || !isDoctorVerified(doctorUser)) {
      return res.status(400).json({ error: "Selected doctor is not available or not yet verified." });
    }

    const appointment = await Appointment.create({
      patient: req.user._id,
      doctor: assignedDoctor,
      date,
      status: 'Pending'
    });

    res.status(201).json({ message: "Appointment booked successfully", appointment });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getAppointmentsForUser = async (req, res) => {
  try {
    let query = {};
    if (req.user.role === 'patient') {
      query = { patient: req.user._id };
    } else if (req.user.role === 'doctor') {
      query = { doctor: req.user._id };
    } else if (req.user.role !== 'admin') {
      return res.status(403).json({ error: "Access denied." });
    }

    const data = await Appointment.find(query)
      .populate({ path: 'patient', select: 'name email' })
      .populate({ path: 'doctor', select: 'name email specialization' });

    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getAppointmentById = async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid appointment ID format." });
    }

    const appointment = await Appointment.findById(id)
      .populate({ path: 'patient', select: 'name email' })
      .populate({ path: 'doctor', select: 'name email specialization' });

    if (!appointment) {
      return res.status(404).json({ error: "Appointment not found." });
    }

    if (req.user.role === 'patient' && appointment.patient._id.toString() !== req.user.id) {
      return res.status(403).json({ error: "Access denied." });
    }
    if (req.user.role === 'doctor' && appointment.doctor._id.toString() !== req.user.id) {
      return res.status(403).json({ error: "Access denied. This appointment belongs to another doctor." });
    }

    res.json(appointment);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
