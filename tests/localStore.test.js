const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const User = require('../models/User');
const SystemConfig = require('../models/SystemConfig');
const SymptomReport = require('../models/SymptomReport');
const Appointment = require('../models/Appointment');
const { enableLocalStore } = require('../config/localStore');

test('localStore persists Users, SystemConfig, SymptomReport.save, and populated Appointments to JSON', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartcare-localstore-'));
  const tmpFile = path.join(tmpDir, 'store.json');

  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  enableLocalStore(tmpFile);

  const admin = await User.create({
    name: 'Owner Admin',
    email: 'admin@test.local',
    password: 'AdminPassword123',
    role: 'admin'
  });
  assert.ok(admin._id);
  assert.ok(admin.password.startsWith('$2'));
  assert.equal(await admin.comparePassword('AdminPassword123'), true);

  // Second admin must fail with duplicate key 11000
  await assert.rejects(
    () => User.create({ name: 'Second', email: 'admin2@test.local', password: 'Password123', role: 'admin' }),
    (err) => err.code === 11000
  );

  await SystemConfig.create({ key: 'admin_setup_completed', value: true });
  const cfg = await SystemConfig.findOne({ key: 'admin_setup_completed' });
  assert.equal(cfg.value, true);

  const patient = await User.create({
    name: 'Pat Local',
    email: 'pat@test.local',
    password: 'password123',
    role: 'patient'
  });

  const doctor = await User.create({
    name: 'Doc Local',
    email: 'doc@test.local',
    password: 'password123',
    role: 'doctor',
    specialization: 'Cardiology',
    medicalRegistrationNumber: 'REG-1001',
    verificationStatus: 'approved',
    isVerified: true
  });

  // new SymptomReport().save()
  const report = new SymptomReport({
    patientId: patient._id,
    patientName: patient.name,
    rawSymptoms: 'Mild chest pressure',
    aiCondition: 'Angina',
    urgency: 'High',
    specialization: 'Cardiology',
    suggestion: 'Consult cardiologist'
  });
  await report.save();
  assert.ok(report._id);

  // Appointment create + populate
  await Appointment.create({
    patient: patient._id,
    doctor: doctor._id,
    date: new Date('2026-12-10T10:00:00Z'),
    status: 'Pending'
  });

  const appts = await Appointment.find({ patient: patient._id })
    .populate({ path: 'patient', select: 'name email' })
    .populate({ path: 'doctor', select: 'name email specialization' });

  assert.equal(appts.length, 1);
  assert.equal(appts[0].patient.name, 'Pat Local');
  assert.equal(appts[0].doctor.specialization, 'Cardiology');

  // Re-initialize from disk file to verify persistence
  enableLocalStore(tmpFile);
  assert.equal(await User.countDocuments({ role: 'admin' }), 1);
  assert.equal(await SymptomReport.countDocuments({}), 1);
});
