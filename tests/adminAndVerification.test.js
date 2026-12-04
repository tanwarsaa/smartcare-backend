const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { Server } = require('socket.io');

const User = require('../models/User');
const SystemConfig = require('../models/SystemConfig');
const SymptomReport = require('../models/SymptomReport');
const Appointment = require('../models/Appointment');
const Emergency = require('../models/Emergency');
const generateToken = require('../utils/generateToken');
const authRoutes = require('../routes/authRoutes');
const adminRoutes = require('../routes/adminRoutes');
const aiRoutes = require('../routes/aiRoutes');
const appointmentRoutes = require('../routes/appointmentRoutes');
const chatRoutes = require('../routes/chatRoutes');
const prescriptionRoutes = require('../routes/prescriptionRoutes');
const reportRoutes = require('../routes/reportRoutes');
const { DOCTOR_DOCS_DIR } = require('../controllers/authController');
const socketHandler = require('../sockets/socketHandler');

function matchesQuery(doc, query = {}) {
  for (const [key, val] of Object.entries(query)) {
    if (key === '$or') {
      if (!val.some((sub) => matchesQuery(doc, sub))) return false;
      continue;
    }
    if (val && typeof val === 'object' && '$ne' in val) {
      if (doc[key] === val.$ne || (doc[key] && val.$ne && doc[key].toString() === val.$ne.toString())) {
        return false;
      }
      continue;
    }
    if (val && typeof val === 'object' && '$in' in val) {
      const allowed = val.$in.map((v) => (v && v.toString ? v.toString() : String(v)));
      const docVal = doc[key] && doc[key].toString ? doc[key].toString() : String(doc[key]);
      if (!allowed.includes(docVal)) return false;
      continue;
    }
    if (val && typeof val === 'object' && '$exists' in val) {
      const exists = doc[key] !== undefined;
      if (exists !== val.$exists) return false;
      continue;
    }
    if (val === null) {
      if (doc[key] !== null && doc[key] !== undefined) return false;
      continue;
    }
    if (!doc[key] || doc[key].toString() !== val.toString()) {
      return false;
    }
  }
  return true;
}

function makeChainable(items) {
  let list = [...items];
  const chain = {
    select(fields) {
      if (fields === '-password') {
        list = list.map((item) => {
          const copy = { ...item };
          delete copy.password;
          return copy;
        });
      }
      return chain;
    },
    sort() {
      list.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
      return chain;
    },
    populate() {
      return chain;
    },
    then(resolve, reject) {
      return Promise.resolve(list).then(resolve, reject);
    }
  };
  return chain;
}

test('Admin setup lock, separate Admin login, doctor credential verification, and strict RBAC', async (t) => {
  const users = [];
  const systemConfigs = [];
  const uploadedDocPaths = [];

  const caseId = new mongoose.Types.ObjectId();
  const patientSeedId = new mongoose.Types.ObjectId();
  const reports = [
    {
      _id: caseId,
      patientId: patientSeedId,
      patientName: 'Seed Patient',
      rawSymptoms: 'Chest pain',
      aiCondition: 'Angina',
      urgency: 'High',
      suggestion: 'Cardiology consult',
      specialization: 'Cardiology',
      assignedDoctor: null,
      status: 'Pending',
      createdAt: new Date()
    }
  ];
  const appointments = [];
  const emergencies = [];

  const orig = {
    userFindOne: User.findOne,
    userFindById: User.findById,
    userFind: User.find,
    userCreate: User.create,
    userCount: User.countDocuments,
    userFindByIdAndUpdate: User.findByIdAndUpdate,
    configFindOne: SystemConfig.findOne,
    configCreate: SystemConfig.create,
    reportFind: SymptomReport.find,
    reportFindById: SymptomReport.findById,
    reportCount: SymptomReport.countDocuments,
    apptCount: Appointment.countDocuments,
    apptCreate: Appointment.create,
    apptFind: Appointment.find,
    emergCount: Emergency.countDocuments,
    emergFind: Emergency.find,
    fetch: global.fetch
  };

  User.findOne = (query) => {
    const found = users.find((u) => matchesQuery(u, query)) || null;
    return {
      select: async (fields) => {
        if (!found) return null;
        const copy = { ...found };
        if (fields === '-password') delete copy.password;
        return copy;
      },
      then: (resolve, reject) => Promise.resolve(found).then(resolve, reject)
    };
  };

  User.findById = (id) => {
    const found = users.find((u) => u._id.toString() === id.toString()) || null;
    return {
      select: async (fields) => {
        if (!found) return null;
        const copy = { ...found };
        if (fields === '-password') delete copy.password;
        return copy;
      },
      then: (resolve, reject) => Promise.resolve(found).then(resolve, reject)
    };
  };

  User.find = (query) => makeChainable(users.filter((u) => matchesQuery(u, query)));
  User.countDocuments = async (query) => users.filter((u) => matchesQuery(u, query)).length;

  User.create = async (data) => {
    if (data.role === 'admin' && users.some((u) => u.role === 'admin')) {
      const dup = new Error('Duplicate admin');
      dup.code = 11000;
      throw dup;
    }
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(data.password, salt);
    const doc = {
      _id: new mongoose.Types.ObjectId(),
      createdAt: new Date(),
      supportingDocuments: [],
      accountStatus: 'active',
      verificationStatus: data.role === 'doctor' ? 'pending' : 'approved',
      isVerified: data.role !== 'doctor',
      ...data,
      password: hashedPassword
    };
    if (Array.isArray(doc.supportingDocuments)) {
      doc.supportingDocuments = doc.supportingDocuments.map((sd) => {
        uploadedDocPaths.push(path.join(DOCTOR_DOCS_DIR, sd.storedName));
        return { _id: new mongoose.Types.ObjectId(), uploadedAt: new Date(), ...sd };
      });
    }
    users.push(doc);
    return doc;
  };

  User.findByIdAndUpdate = (id, update) => {
    const idx = users.findIndex((u) => u._id.toString() === id.toString());
    const updated = idx === -1 ? null : (users[idx] = { ...users[idx], ...(update.$set || update) });
    return {
      select: async (fields) => {
        if (!updated) return null;
        const copy = { ...updated };
        if (fields === '-password') delete copy.password;
        return copy;
      },
      then: (resolve, reject) => Promise.resolve(updated).then(resolve, reject)
    };
  };

  SystemConfig.findOne = async (query) => systemConfigs.find((c) => matchesQuery(c, query)) || null;
  SystemConfig.create = async (data) => {
    const doc = { _id: new mongoose.Types.ObjectId(), ...data };
    systemConfigs.push(doc);
    return doc;
  };

  SymptomReport.find = (query) => makeChainable(reports.filter((r) => matchesQuery(r, query)));
  SymptomReport.findById = async (id) => reports.find((r) => r._id.toString() === id.toString()) || null;
  SymptomReport.countDocuments = async (query) => reports.filter((r) => matchesQuery(r, query)).length;

  Appointment.countDocuments = async (query) => appointments.filter((a) => matchesQuery(a, query)).length;
  Appointment.create = async (data) => {
    const doc = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...data };
    appointments.push(doc);
    return doc;
  };
  Appointment.find = (query) => makeChainable(appointments.filter((a) => matchesQuery(a, query)));

  Emergency.countDocuments = async (query) => emergencies.filter((e) => matchesQuery(e, query)).length;
  Emergency.find = (query) => makeChainable(emergencies.filter((e) => matchesQuery(e, query)));

  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, { cors: { origin: '*' } });
  app.set('io', io);
  socketHandler(io);

  app.use(express.json());
  app.use('/api/auth', authRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/ai', aiRoutes);
  app.use('/api/appointments', appointmentRoutes);
  app.use('/api/chat', chatRoutes);
  app.use('/api/prescription', prescriptionRoutes);
  app.use('/api/reports', reportRoutes);

  const baseUrl = await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve(`http://127.0.0.1:${port}`);
    });
  });

  const realFetch = orig.fetch;
  t.after(async () => {
    User.findOne = orig.userFindOne;
    User.findById = orig.userFindById;
    User.find = orig.userFind;
    User.create = orig.userCreate;
    User.countDocuments = orig.userCount;
    User.findByIdAndUpdate = orig.userFindByIdAndUpdate;
    SystemConfig.findOne = orig.configFindOne;
    SystemConfig.create = orig.configCreate;
    SymptomReport.find = orig.reportFind;
    SymptomReport.findById = orig.reportFindById;
    SymptomReport.countDocuments = orig.reportCount;
    Appointment.countDocuments = orig.apptCount;
    Appointment.create = orig.apptCreate;
    Appointment.find = orig.apptFind;
    Emergency.countDocuments = orig.emergCount;
    Emergency.find = orig.emergFind;
    global.fetch = orig.fetch;

    for (const filePath of uploadedDocPaths) {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    }

    await new Promise((resolve) => {
      io.close();
      server.close(resolve);
    });
  });

  const api = async (urlPath, { method = 'GET', token, body } = {}) => {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let fetchBody;
    if (body instanceof FormData) {
      fetchBody = body;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      fetchBody = JSON.stringify(body);
    }
    const res = await realFetch(`${baseUrl}${urlPath}`, { method, headers, body: fetchBody });
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json')
      ? await res.json()
      : contentType.includes('application/pdf')
        ? Buffer.from(await res.arrayBuffer())
        : await res.text();
    return { status: res.status, contentType, data };
  };

  // 1. Before setup: adminExists is false
  const statusBefore = await api('/api/admin/setup-status');
  assert.equal(statusBefore.status, 200);
  assert.equal(statusBefore.data.adminExists, false);

  // 2. Owner creates the first Admin account using email and password
  const setupRes = await api('/api/admin/setup', {
    method: 'POST',
    body: { email: 'owner@smartcare.ai', password: 'StrongOwnerPassword123' }
  });
  assert.equal(setupRes.status, 201);
  assert.equal(setupRes.data.role, 'admin');
  assert.ok(setupRes.data.token);

  // Password must be hashed with bcrypt in DB
  const savedAdmin = users.find((u) => u.email === 'owner@smartcare.ai');
  assert.ok(savedAdmin.password.startsWith('$2'));
  assert.notEqual(savedAdmin.password, 'StrongOwnerPassword123');

  // 3. Admin registration is permanently disabled after first setup
  const statusAfter = await api('/api/admin/setup-status');
  assert.equal(statusAfter.data.adminExists, true);

  const secondAdminSetup = await api('/api/admin/setup', {
    method: 'POST',
    body: { email: 'attacker@smartcare.ai', password: 'Password1234' }
  });
  assert.equal(secondAdminSetup.status, 403);

  const publicAdminSignup = await api('/api/auth/register', {
    method: 'POST',
    body: { name: 'Attacker', email: 'attacker2@smartcare.ai', password: 'Password1234', role: 'admin' }
  });
  assert.equal(publicAdminSignup.status, 403);

  // 4. Separate Admin login works; Admin is blocked on standard /api/auth/login
  const adminOnUserLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'owner@smartcare.ai', password: 'StrongOwnerPassword123' }
  });
  assert.equal(adminOnUserLogin.status, 403);

  const adminLogin = await api('/api/admin/login', {
    method: 'POST',
    body: { email: 'owner@smartcare.ai', password: 'StrongOwnerPassword123' }
  });
  assert.equal(adminLogin.status, 200);
  const adminToken = adminLogin.data.token;

  // 5. Patient registration & login remain intact
  const patientReg = await api('/api/auth/register', {
    method: 'POST',
    body: { name: 'John Patient', email: 'john@patient.com', password: 'password123', role: 'patient' }
  });
  assert.equal(patientReg.status, 201);
  const patientLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'john@patient.com', password: 'password123' }
  });
  assert.equal(patientLogin.status, 200);
  const patientToken = patientLogin.data.token;

  // Patient cannot sign in on Admin login or access Admin routes
  assert.equal((await api('/api/admin/login', {
    method: 'POST',
    body: { email: 'john@patient.com', password: 'password123' }
  })).status, 403);
  assert.equal((await api('/api/admin/stats', { token: patientToken })).status, 403);

  // 6. Doctor registration requires registration number, specialization & supporting documents
  const missingRegForm = new FormData();
  missingRegForm.append('name', 'Dr. Missing Reg');
  missingRegForm.append('email', 'missing@doc.com');
  missingRegForm.append('password', 'password123');
  missingRegForm.append('role', 'doctor');
  missingRegForm.append('specialization', 'Cardiology');
  missingRegForm.append('supportingDocuments', new Blob(['%PDF-1.4 doc'], { type: 'application/pdf' }), 'license.pdf');
  assert.equal((await api('/api/auth/register', { method: 'POST', body: missingRegForm })).status, 400);

  const missingDocForm = new FormData();
  missingDocForm.append('name', 'Dr. Missing Doc');
  missingDocForm.append('email', 'missingdoc@doc.com');
  missingDocForm.append('password', 'password123');
  missingDocForm.append('role', 'doctor');
  missingDocForm.append('specialization', 'Cardiology');
  missingDocForm.append('medicalRegistrationNumber', 'NMC-99100');
  assert.equal((await api('/api/auth/register', { method: 'POST', body: missingDocForm })).status, 400);

  // Valid doctor registration with manual-review registration number
  const manualDocForm = new FormData();
  manualDocForm.append('name', 'Dr. Alice Cardio');
  manualDocForm.append('email', 'alice@doc.com');
  manualDocForm.append('password', 'password123');
  manualDocForm.append('role', 'doctor');
  manualDocForm.append('specialization', 'Cardiology');
  manualDocForm.append('medicalRegistrationNumber', 'NMC-2026-48192');
  manualDocForm.append('supportingDocuments', new Blob(['%PDF-1.4 medical-license'], { type: 'application/pdf' }), 'medical_license.pdf');

  const manualDocReg = await api('/api/auth/register', { method: 'POST', body: manualDocForm });
  assert.equal(manualDocReg.status, 201);
  assert.equal(manualDocReg.data.verificationStatus, 'pending');
  assert.equal(manualDocReg.data.isVerified, false);
  const manualDocId = manualDocReg.data.userId;

  // 7. Pending doctor cannot log in or access doctor features/patient data (even with forged/prior token)
  const pendingLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'alice@doc.com', password: 'password123' }
  });
  assert.equal(pendingLogin.status, 403);

  const pendingDocToken = generateToken(manualDocId, 'doctor', 'Dr. Alice Cardio', 'Cardiology');
  assert.equal((await api('/api/ai/doctor-queue', { token: pendingDocToken })).status, 403);
  assert.equal((await api(`/api/ai/cases/${caseId}`, { token: pendingDocToken })).status, 403);
  assert.equal((await api(`/api/ai/cases/${caseId}/claim`, { method: 'POST', token: pendingDocToken })).status, 403);
  assert.equal((await api('/api/ai/medical-history', { token: pendingDocToken })).status, 403);
  assert.equal((await api('/api/appointments', { token: pendingDocToken })).status, 403);

  // Patient cannot book an appointment with an unverified doctor
  assert.equal((await api('/api/appointments', {
    method: 'POST',
    token: patientToken,
    body: { doctorId: manualDocId, date: new Date().toISOString() }
  })).status, 400);

  // 8. Official Registry verification path (mocked CMS NPPES response)
  global.fetch = async (url, opts) => {
    if (String(url).includes('npiregistry.cms.hhs.gov/api/')) {
      return {
        ok: true,
        json: async () => ({
          result_count: 1,
          results: [{
            number: '1234567893',
            basic: {
              first_name: 'Nadia',
              last_name: 'Neuro',
              credential: 'MD',
              status: 'A'
            },
            taxonomies: [{ desc: 'Neurology', primary: true }]
          }]
        })
      };
    }
    return realFetch(url, opts);
  };

  const npiDocForm = new FormData();
  npiDocForm.append('name', 'Dr. Nadia Neuro');
  npiDocForm.append('email', 'nadia@doc.com');
  npiDocForm.append('password', 'password123');
  npiDocForm.append('role', 'doctor');
  npiDocForm.append('specialization', 'Neurology');
  npiDocForm.append('medicalRegistrationNumber', '1234567893');
  npiDocForm.append('supportingDocuments', new Blob(['%PDF-1.4 npi-cert'], { type: 'application/pdf' }), 'npi_cert.pdf');

  const npiDocReg = await api('/api/auth/register', { method: 'POST', body: npiDocForm });
  assert.equal(npiDocReg.status, 201);
  assert.equal(npiDocReg.data.verificationStatus, 'approved');
  assert.equal(npiDocReg.data.isVerified, true);
  assert.equal(npiDocReg.data.verificationMethod, 'official_registry');

  // 9. Admin Dashboard Stats, Users, Supporting Documents, and Approve / Reject / Suspend
  const statsRes = await api('/api/admin/stats', { token: adminToken });
  assert.equal(statsRes.status, 200);
  assert.equal(statsRes.data.totalPatients, 1);
  assert.equal(statsRes.data.totalDoctors, 2);
  assert.equal(statsRes.data.verifiedDoctors, 1);
  assert.equal(statsRes.data.pendingApplications, 1);
  assert.equal(statsRes.data.totalMedicalCases, 1);

  const pendingListRes = await api('/api/admin/doctors/pending', { token: adminToken });
  assert.equal(pendingListRes.status, 200);
  assert.equal(pendingListRes.data.length, 1);
  assert.equal(pendingListRes.data[0].password, undefined);
  const uploadedDocId = pendingListRes.data[0].supportingDocuments[0]._id;

  // Non-admin cannot download doctor credential documents
  assert.equal((await api(`/api/admin/doctors/${manualDocId}/documents/${uploadedDocId}`, { token: patientToken })).status, 403);

  // Admin can view supporting document
  const docDownload = await api(`/api/admin/doctors/${manualDocId}/documents/${uploadedDocId}`, { token: adminToken });
  assert.equal(docDownload.status, 200);
  assert.match(docDownload.contentType, /application\/pdf/);

  // Admin approves Dr. Alice Cardio
  const approveRes = await api(`/api/admin/doctors/${manualDocId}/approve`, {
    method: 'PATCH',
    token: adminToken,
    body: { reviewNotes: 'Verified NMC certificate manually.' }
  });
  assert.equal(approveRes.status, 200);
  assert.equal(approveRes.data.doctor.verificationStatus, 'approved');
  assert.equal(approveRes.data.doctor.isVerified, true);

  // Verified doctor can now log in and access doctor queue & claim matching case
  const verifiedLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'alice@doc.com', password: 'password123' }
  });
  assert.equal(verifiedLogin.status, 200);
  const verifiedDocToken = verifiedLogin.data.token;

  const queueRes = await api('/api/ai/doctor-queue', { token: verifiedDocToken });
  assert.equal(queueRes.status, 200);
  assert.equal(queueRes.data.availableCases.length, 1);

  // Admin suspends Dr. Alice Cardio -> immediately blocked from login & API
  const suspendRes = await api(`/api/admin/doctors/${manualDocId}/suspend`, {
    method: 'PATCH',
    token: adminToken,
    body: { reviewNotes: 'Temporary compliance suspension' }
  });
  assert.equal(suspendRes.status, 200);
  assert.equal(suspendRes.data.doctor.verificationStatus, 'suspended');

  assert.equal((await api('/api/ai/doctor-queue', { token: verifiedDocToken })).status, 403);
  assert.equal((await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'alice@doc.com', password: 'password123' }
  })).status, 403);

  // Admin rejects a third doctor application
  const thirdDocForm = new FormData();
  thirdDocForm.append('name', 'Dr. Reject Test');
  thirdDocForm.append('email', 'reject@doc.com');
  thirdDocForm.append('password', 'password123');
  thirdDocForm.append('role', 'doctor');
  thirdDocForm.append('specialization', 'Dermatology');
  thirdDocForm.append('medicalRegistrationNumber', 'FAKE-0001');
  thirdDocForm.append('supportingDocuments', new Blob(['%PDF-1.4 fake'], { type: 'application/pdf' }), 'doc.pdf');
  const thirdDocReg = await api('/api/auth/register', { method: 'POST', body: thirdDocForm });
  assert.equal(thirdDocReg.status, 201);

  const rejectRes = await api(`/api/admin/doctors/${thirdDocReg.data.userId}/reject`, {
    method: 'PATCH',
    token: adminToken,
    body: { reviewNotes: 'Unverifiable document' }
  });
  assert.equal(rejectRes.status, 200);
  assert.equal(rejectRes.data.doctor.verificationStatus, 'rejected');

  const rejectedLogin = await api('/api/auth/login', {
    method: 'POST',
    body: { email: 'reject@doc.com', password: 'password123' }
  });
  assert.equal(rejectedLogin.status, 403);
  assert.equal(rejectedLogin.data.verificationStatus, 'rejected');

  // Admin can view all cases & users without password leaks
  const allUsersRes = await api('/api/admin/users', { token: adminToken });
  assert.equal(allUsersRes.status, 200);
  assert.ok(allUsersRes.data.every((u) => u.password === undefined));

  const allCasesRes = await api('/api/admin/cases', { token: adminToken });
  assert.equal(allCasesRes.status, 200);
  assert.equal(allCasesRes.data.length, 1);
});
