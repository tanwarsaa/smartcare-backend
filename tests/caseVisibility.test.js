const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const mongoose = require('mongoose');
const { Server } = require('socket.io');

const User = require('../models/User');
const SymptomReport = require('../models/SymptomReport');
const Prescription = require('../models/Prescription');
const ChatMessage = require('../models/ChatMessage');
const MedicalFile = require('../models/MedicalFile');
const generateToken = require('../utils/generateToken');
const {
  normalizeSpecialization,
  canonicalizeSpecialization,
  specializationsMatch,
  inferSpecialization
} = require('../utils/specialization');
const aiRoutes = require('../routes/aiRoutes');
const prescriptionRoutes = require('../routes/prescriptionRoutes');
const authRoutes = require('../routes/authRoutes');
const chatRoutes = require('../routes/chatRoutes');
const reportRoutes = require('../routes/reportRoutes');
const { UPLOAD_DIR } = require('../controllers/reportController');
const socketHandler = require('../sockets/socketHandler');

const ids = {
  cardio1: new mongoose.Types.ObjectId(),
  cardio2: new mongoose.Types.ObjectId(),
  derm1: new mongoose.Types.ObjectId(),
  noSpecDoc: new mongoose.Types.ObjectId(),
  patient1: new mongoose.Types.ObjectId(),
  patient2: new mongoose.Types.ObjectId(),
  caseAssignedToCardio1: new mongoose.Types.ObjectId(),
  caseAssignedToCardio2: new mongoose.Types.ObjectId(),
  caseUnassignedCardio: new mongoose.Types.ObjectId(),
  caseUnassignedDerm: new mongoose.Types.ObjectId(),
  caseUnassignedNeuro: new mongoose.Types.ObjectId(),
  caseTreatedCardio1: new mongoose.Types.ObjectId()
};

const usersById = {
  [ids.cardio1.toString()]: {
    _id: ids.cardio1,
    name: 'Alice Heart',
    role: 'doctor',
    specialization: 'Cardiology',
    verificationStatus: 'approved',
    isVerified: true,
    accountStatus: 'active'
  },
  [ids.cardio2.toString()]: {
    _id: ids.cardio2,
    name: 'Bob Pulse',
    role: 'doctor',
    specialization: 'Cardiologist',
    verificationStatus: 'approved',
    isVerified: true,
    accountStatus: 'active'
  },
  [ids.derm1.toString()]: {
    _id: ids.derm1,
    name: 'Cara Skin',
    role: 'doctor',
    specialization: 'Dermatology',
    verificationStatus: 'approved',
    isVerified: true,
    accountStatus: 'active'
  },
  [ids.noSpecDoc.toString()]: {
    _id: ids.noSpecDoc,
    name: 'Dan Generic',
    role: 'doctor',
    specialization: null,
    verificationStatus: 'approved',
    isVerified: true,
    accountStatus: 'active'
  },
  [ids.patient1.toString()]: {
    _id: ids.patient1,
    name: 'Pat One',
    role: 'patient',
    specialization: null,
    verificationStatus: 'approved',
    isVerified: true,
    accountStatus: 'active'
  },
  [ids.patient2.toString()]: {
    _id: ids.patient2,
    name: 'Pat Two',
    role: 'patient',
    specialization: null,
    verificationStatus: 'approved',
    isVerified: true,
    accountStatus: 'active'
  }
};

function createInitialReports() {
  return [
    {
      _id: ids.caseAssignedToCardio1,
      patientId: ids.patient1,
      patientName: 'Pat One',
      rawSymptoms: 'Chest tightness and palpitations',
      aiCondition: 'Arrhythmia',
      urgency: 'High',
      suggestion: 'Immediate ECG',
      specialization: 'Cardiology',
      assignedDoctor: ids.cardio1,
      status: 'Assigned',
      createdAt: new Date('2026-01-01T10:00:00Z')
    },
    {
      _id: ids.caseAssignedToCardio2,
      patientId: ids.patient2,
      patientName: 'Pat Two',
      rawSymptoms: 'Elevated blood pressure',
      aiCondition: 'Hypertension',
      urgency: 'Medium',
      suggestion: 'Monitor BP',
      specialization: 'Cardiology',
      assignedDoctor: ids.cardio2,
      status: 'Assigned',
      createdAt: new Date('2026-01-01T11:00:00Z')
    },
    {
      _id: ids.caseUnassignedCardio,
      patientId: ids.patient1,
      patientName: 'Pat One',
      rawSymptoms: 'Sharp chest pain on exertion',
      aiCondition: 'Angina',
      urgency: 'High',
      suggestion: 'Cardiology consult',
      specialization: 'Cardiology',
      assignedDoctor: null,
      status: 'Pending',
      createdAt: new Date('2026-01-01T12:00:00Z')
    },
    {
      _id: ids.caseUnassignedDerm,
      patientId: ids.patient2,
      patientName: 'Pat Two',
      rawSymptoms: 'Itchy red rash on arms',
      aiCondition: 'Contact Dermatitis',
      urgency: 'Low',
      suggestion: 'Topical cream',
      specialization: 'Dermatology',
      assignedDoctor: null,
      status: 'Pending',
      createdAt: new Date('2026-01-01T13:00:00Z')
    },
    {
      _id: ids.caseUnassignedNeuro,
      patientId: ids.patient1,
      patientName: 'Pat One',
      rawSymptoms: 'Severe migraine with aura',
      aiCondition: 'Migraine',
      urgency: 'Medium',
      suggestion: 'Neurology follow-up',
      specialization: 'Neurology',
      assignedDoctor: null,
      status: 'Pending',
      createdAt: new Date('2026-01-01T14:00:00Z')
    },
    {
      _id: ids.caseTreatedCardio1,
      patientId: ids.patient1,
      patientName: 'Pat One',
      rawSymptoms: 'Old chest discomfort',
      aiCondition: 'Resolved',
      urgency: 'Low',
      suggestion: 'Follow up',
      specialization: 'Cardiology',
      assignedDoctor: ids.cardio1,
      status: 'treated',
      createdAt: new Date('2026-01-01T08:00:00Z')
    }
  ];
}

function matchesQuery(doc, query) {
  for (const [key, val] of Object.entries(query)) {
    if (key === '$or') {
      const anyMatch = val.some((subQuery) => matchesQuery(doc, subQuery));
      if (!anyMatch) return false;
      continue;
    }
    if (val && typeof val === 'object' && '$in' in val) {
      const allowed = val.$in.map((v) => (v && v.toString ? v.toString() : String(v)));
      const docVal = doc[key] && doc[key].toString ? doc[key].toString() : String(doc[key]);
      if (!allowed.includes(docVal)) return false;
      continue;
    }
    if (val && typeof val === 'object' && '$ne' in val) {
      if (doc[key] === val.$ne || (doc[key] && val.$ne && doc[key].toString() === val.$ne.toString())) {
        return false;
      }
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

async function startTestServer() {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, { cors: { origin: '*' } });
  app.set('io', io);
  socketHandler(io);

  app.use(express.json());
  app.use('/api/auth', authRoutes);
  app.use('/api/ai', aiRoutes);
  app.use('/api/prescription', prescriptionRoutes);
  app.use('/api/chat', chatRoutes);
  app.use('/api/reports', reportRoutes);

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, io, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test('specialization matching handles case, aliases, and missing values safely', () => {
  assert.equal(normalizeSpecialization('  Cardiologist '), 'cardiology');
  assert.equal(canonicalizeSpecialization('cardiologist'), 'Cardiology');
  assert.equal(specializationsMatch('Cardiology', 'cardiologist'), true);
  assert.equal(specializationsMatch('Cardiology', 'Dermatology'), false);
  assert.equal(specializationsMatch(null, 'Cardiology'), false);
  assert.equal(specializationsMatch('Cardiology', ''), false);
  assert.equal(inferSpecialization('Acute myocardial chest pain', ''), 'Cardiology');
});

test('JWT + RBAC + case visibility, status tracking, chat, medical history, and report upload', async (t) => {
  const reports = createInitialReports();
  const prescriptions = [];
  const chatMessages = [];
  const medicalFiles = [];
  const uploadedDiskFiles = [];

  const orig = {
    userFindById: User.findById,
    userFind: User.find,
    reportFind: SymptomReport.find,
    reportFindById: SymptomReport.findById,
    reportFindOneAndUpdate: SymptomReport.findOneAndUpdate,
    reportFindByIdAndUpdate: SymptomReport.findByIdAndUpdate,
    reportSave: SymptomReport.prototype.save,
    rxCreate: Prescription.create,
    rxFind: Prescription.find,
    rxFindById: Prescription.findById,
    chatFind: ChatMessage.find,
    chatCreate: ChatMessage.create,
    fileFind: MedicalFile.find,
    fileCreate: MedicalFile.create,
    fileFindById: MedicalFile.findById,
    fetch: global.fetch
  };

  User.findById = (id) => ({
    select: async () => usersById[id.toString()] || null
  });
  User.find = (query) => ({
    select: async () => Object.values(usersById).filter((u) => matchesQuery(u, query))
  });

  SymptomReport.find = (query) => ({
    sort: async () => reports.filter((r) => matchesQuery(r, query)).sort((a, b) => b.createdAt - a.createdAt)
  });
  SymptomReport.findById = async (id) => reports.find((r) => r._id.toString() === id.toString()) || null;
  SymptomReport.findOneAndUpdate = async (query, update) => {
    const idx = reports.findIndex((r) => matchesQuery(r, query));
    if (idx === -1) return null;
    reports[idx] = { ...reports[idx], ...(update.$set || update) };
    return reports[idx];
  };
  SymptomReport.findByIdAndUpdate = async (id, update) => {
    const idx = reports.findIndex((r) => r._id.toString() === id.toString());
    if (idx === -1) return null;
    reports[idx] = { ...reports[idx], ...(update.$set || update) };
    return reports[idx];
  };
  SymptomReport.prototype.save = async function () {
    reports.push(this.toObject ? this.toObject() : this);
    return this;
  };

  Prescription.create = async (data) => {
    const doc = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...data };
    prescriptions.push(doc);
    return doc;
  };
  Prescription.find = (query) => ({
    sort: async () => prescriptions.filter((p) => matchesQuery(p, query)).sort((a, b) => b.createdAt - a.createdAt)
  });
  Prescription.findById = async (id) => prescriptions.find((p) => p._id.toString() === id.toString()) || null;

  ChatMessage.find = (query) => ({
    sort: async () => chatMessages.filter((m) => matchesQuery(m, query)).sort((a, b) => a.createdAt - b.createdAt)
  });
  ChatMessage.create = async (data) => {
    const doc = { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), ...data };
    chatMessages.push(doc);
    return doc;
  };

  MedicalFile.find = (query) => {
    const list = () => medicalFiles.filter((f) => matchesQuery(f, query));
    return {
      select: () => ({
        sort: async () => list().sort((a, b) => b.uploadedAt - a.uploadedAt)
      }),
      sort: async () => list().sort((a, b) => b.uploadedAt - a.uploadedAt)
    };
  };
  MedicalFile.create = async (data) => {
    const doc = { _id: new mongoose.Types.ObjectId(), uploadedAt: new Date(), ...data };
    medicalFiles.push(doc);
    uploadedDiskFiles.push(path.join(UPLOAD_DIR, doc.storedName));
    return doc;
  };
  MedicalFile.findById = async (id) => medicalFiles.find((f) => f._id.toString() === id.toString()) || null;

  const { server, io, baseUrl } = await startTestServer();
  const realFetch = orig.fetch;

  t.after(async () => {
    User.findById = orig.userFindById;
    User.find = orig.userFind;
    SymptomReport.find = orig.reportFind;
    SymptomReport.findById = orig.reportFindById;
    SymptomReport.findOneAndUpdate = orig.reportFindOneAndUpdate;
    SymptomReport.findByIdAndUpdate = orig.reportFindByIdAndUpdate;
    SymptomReport.prototype.save = orig.reportSave;
    Prescription.create = orig.rxCreate;
    Prescription.find = orig.rxFind;
    Prescription.findById = orig.rxFindById;
    ChatMessage.find = orig.chatFind;
    ChatMessage.create = orig.chatCreate;
    MedicalFile.find = orig.fileFind;
    MedicalFile.create = orig.fileCreate;
    MedicalFile.findById = orig.fileFindById;
    global.fetch = orig.fetch;

    for (const filePath of uploadedDiskFiles) {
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
    let data;
    if (contentType.includes('application/json')) {
      data = await res.json();
    } else if (contentType.includes('application/pdf') || contentType.includes('image/')) {
      data = Buffer.from(await res.arrayBuffer());
    } else {
      data = await res.text();
    }
    return { status: res.status, contentType, data };
  };

  const tokenCardio1 = generateToken(ids.cardio1, 'doctor', 'Alice Heart', 'Cardiology');
  const tokenCardio2 = generateToken(ids.cardio2, 'doctor', 'Bob Pulse', 'Cardiologist');
  const tokenDerm1 = generateToken(ids.derm1, 'doctor', 'Cara Skin', 'Dermatology');
  const tokenNoSpec = generateToken(ids.noSpecDoc, 'doctor', 'Dan Generic', null);
  const tokenPatient1 = generateToken(ids.patient1, 'patient', 'Pat One', null);
  const tokenPatient2 = generateToken(ids.patient2, 'patient', 'Pat Two', null);

  // 1. RBAC & Queue Isolation
  assert.equal((await api('/api/ai/doctor-queue')).status, 401);
  assert.equal((await api('/api/ai/doctor-queue', { token: tokenPatient1 })).status, 403);

  const cardio1Queue = await api('/api/ai/doctor-queue', { token: tokenCardio1 });
  assert.equal(cardio1Queue.status, 200);
  assert.deepEqual(cardio1Queue.data.assignedCases.map((c) => c._id.toString()), [ids.caseAssignedToCardio1.toString()]);
  assert.deepEqual(cardio1Queue.data.availableCases.map((c) => c._id.toString()), [ids.caseUnassignedCardio.toString()]);

  const cardio2Queue = await api('/api/ai/doctor-queue', { token: tokenCardio2 });
  assert.deepEqual(cardio2Queue.data.assignedCases.map((c) => c._id.toString()), [ids.caseAssignedToCardio2.toString()]);

  const dermQueue = await api('/api/ai/doctor-queue', { token: tokenDerm1 });
  assert.deepEqual(dermQueue.data.availableCases.map((c) => c._id.toString()), [ids.caseUnassignedDerm.toString()]);

  const noSpecQueue = await api('/api/ai/doctor-queue', { token: tokenNoSpec });
  assert.equal(noSpecQueue.data.availableCases.length, 0);

  // 2. Direct API / URL manipulation protections
  assert.equal((await api(`/api/ai/cases/${ids.caseAssignedToCardio1}`, { token: tokenCardio2 })).status, 403);
  assert.equal((await api(`/api/ai/cases/${ids.caseUnassignedCardio}`, { token: tokenDerm1 })).status, 403);
  assert.equal((await api(`/api/ai/cases/${ids.caseAssignedToCardio1}`, { token: tokenCardio1 })).status, 200);
  assert.equal((await api(`/api/ai/cases/${ids.caseAssignedToCardio1}`, { token: tokenPatient2 })).status, 403);

  // 3. Claim & Case Status Tracking (Pending -> Assigned -> In Progress -> Completed)
  assert.equal((await api(`/api/ai/cases/${ids.caseUnassignedCardio}/claim`, { method: 'POST', token: tokenDerm1 })).status, 403);
  const cardio1Claim = await api(`/api/ai/cases/${ids.caseUnassignedCardio}/claim`, { method: 'POST', token: tokenCardio1 });
  assert.equal(cardio1Claim.status, 200);
  assert.equal(cardio1Claim.data.case.status, 'Assigned');
  assert.equal(cardio1Claim.data.case.assignedDoctor.toString(), ids.cardio1.toString());

  // Cross-doctor status update blocked
  assert.equal((await api(`/api/ai/cases/${ids.caseUnassignedCardio}/status`, {
    method: 'PATCH',
    token: tokenCardio2,
    body: { status: 'In Progress' }
  })).status, 403);

  // Patient cannot manually force status
  assert.equal((await api(`/api/ai/cases/${ids.caseUnassignedCardio}/status`, {
    method: 'PATCH',
    token: tokenPatient1,
    body: { status: 'Completed' }
  })).status, 403);

  // Assigned doctor updates status to In Progress
  const inProgressRes = await api(`/api/ai/cases/${ids.caseUnassignedCardio}/status`, {
    method: 'PATCH',
    token: tokenCardio1,
    body: { status: 'In Progress' }
  });
  assert.equal(inProgressRes.status, 200);
  assert.equal(inProgressRes.data.case.status, 'In Progress');

  // 4. Patient-Doctor Chat Authorization & Persistence
  assert.equal((await api(`/api/chat/${ids.caseUnassignedDerm}`, { token: tokenPatient2 })).status, 403); // unassigned
  assert.equal((await api(`/api/chat/${ids.caseAssignedToCardio1}`, { token: tokenCardio2 })).status, 403); // wrong doctor
  assert.equal((await api(`/api/chat/${ids.caseAssignedToCardio1}`, { token: tokenPatient2 })).status, 403); // wrong patient

  const p1Msg = await api(`/api/chat/${ids.caseAssignedToCardio1}`, {
    method: 'POST',
    token: tokenPatient1,
    body: { text: 'Hello Doctor, my chest feels tight.' }
  });
  assert.equal(p1Msg.status, 201);

  const d1Msg = await api(`/api/chat/${ids.caseAssignedToCardio1}`, {
    method: 'POST',
    token: tokenCardio1,
    body: { text: 'Please rest and upload your recent ECG.' }
  });
  assert.equal(d1Msg.status, 201);

  const chatHist = await api(`/api/chat/${ids.caseAssignedToCardio1}`, { token: tokenCardio1 });
  assert.equal(chatHist.status, 200);
  assert.equal(chatHist.data.length, 2);

  // 5. Medical Report Upload (PDF & Image) + Strict Authorization
  const badForm = new FormData();
  badForm.append('file', new Blob(['malicious'], { type: 'text/plain' }), 'notes.txt');
  const badUpload = await api(`/api/reports/${ids.caseAssignedToCardio1}/upload`, {
    method: 'POST',
    token: tokenPatient1,
    body: badForm
  });
  assert.equal(badUpload.status, 400);

  const otherPatientForm = new FormData();
  otherPatientForm.append('file', new Blob(['%PDF-1.4 fake'], { type: 'application/pdf' }), 'blood.pdf');
  const crossPatientUpload = await api(`/api/reports/${ids.caseAssignedToCardio1}/upload`, {
    method: 'POST',
    token: tokenPatient2,
    body: otherPatientForm
  });
  assert.equal(crossPatientUpload.status, 403);

  const validForm = new FormData();
  validForm.append('file', new Blob(['%PDF-1.4 blood-report'], { type: 'application/pdf' }), 'cbc_report.pdf');
  validForm.append('description', 'CBC Blood Report');
  const goodUpload = await api(`/api/reports/${ids.caseAssignedToCardio1}/upload`, {
    method: 'POST',
    token: tokenPatient1,
    body: validForm
  });
  assert.equal(goodUpload.status, 201);
  const uploadedFileId = goodUpload.data._id;

  // Assigned doctor can list & download; unassigned/other doctor is blocked
  assert.equal((await api(`/api/reports/case/${ids.caseAssignedToCardio1}`, { token: tokenCardio2 })).status, 403);
  assert.equal((await api(`/api/reports/file/${uploadedFileId}`, { token: tokenCardio2 })).status, 403);

  const doctorFileList = await api(`/api/reports/case/${ids.caseAssignedToCardio1}`, { token: tokenCardio1 });
  assert.equal(doctorFileList.status, 200);
  assert.equal(doctorFileList.data.length, 1);

  const doctorDownloadFile = await api(`/api/reports/file/${uploadedFileId}`, { token: tokenCardio1 });
  assert.equal(doctorDownloadFile.status, 200);
  assert.match(doctorDownloadFile.contentType, /application\/pdf/);

  // 6. Prescription PDF generation saves Prescription, sets Completed, & allows PDF download from History
  assert.equal((await api('/api/prescription/download', {
    method: 'POST',
    token: tokenCardio2,
    body: { appointmentId: ids.caseAssignedToCardio1.toString(), medicines: 'Test' }
  })).status, 403);

  const rxRes = await api('/api/prescription/download', {
    method: 'POST',
    token: tokenCardio1,
    body: {
      appointmentId: ids.caseAssignedToCardio1.toString(),
      medicines: 'Metoprolol 25mg',
      instructions: 'Take daily'
    }
  });
  assert.equal(rxRes.status, 200);
  assert.match(rxRes.contentType, /application\/pdf/);
  assert.equal(prescriptions.length, 1);

  // Completed case no longer in active assignedCases queue
  const queueAfterComplete = await api('/api/ai/doctor-queue', { token: tokenCardio1 });
  assert.equal(
    queueAfterComplete.data.assignedCases.some((c) => c._id.toString() === ids.caseAssignedToCardio1.toString()),
    false
  );

  // Medical History for patient includes completed consultation, prescription, and uploaded report
  const patientHistory = await api('/api/ai/medical-history', { token: tokenPatient1 });
  assert.equal(patientHistory.status, 200);
  const completedItem = patientHistory.data.find((c) => c._id.toString() === ids.caseAssignedToCardio1.toString());
  assert.equal(completedItem.status, 'Completed');
  assert.equal(completedItem.assignedDoctorInfo.name, 'Alice Heart');
  assert.equal(completedItem.prescriptions.length, 1);
  assert.equal(completedItem.reports.length, 1);

  // Medical History for doctor 2 NEVER includes doctor 1's cases
  const cardio2History = await api('/api/ai/medical-history', { token: tokenCardio2 });
  assert.equal(
    cardio2History.data.some((c) => c._id.toString() === ids.caseAssignedToCardio1.toString()),
    false
  );

  // Stored Prescription PDF download authorization
  const rxId = prescriptions[0]._id.toString();
  assert.equal((await api(`/api/prescription/${rxId}/pdf`, { token: tokenPatient2 })).status, 403);
  assert.equal((await api(`/api/prescription/${rxId}/pdf`, { token: tokenCardio2 })).status, 403);
  const patientRxPdf = await api(`/api/prescription/${rxId}/pdf`, { token: tokenPatient1 });
  assert.equal(patientRxPdf.status, 200);
  assert.match(patientRxPdf.contentType, /application\/pdf/);

  // 7. Existing AI Symptom Check workflow stays intact
  process.env.GEMINI_API_KEY = 'test-key';
  global.fetch = async (url, opts) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      return {
        ok: true,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  condition: 'Atopic Dermatitis',
                  urgency: 'Low',
                  specialization: 'Dermatology',
                  suggestion: 'Use gentle moisturizer'
                })
              }]
            }
          }]
        })
      };
    }
    return realFetch(url, opts);
  };

  const aiRes = await api('/api/ai/symptom-check', {
    method: 'POST',
    token: tokenPatient1,
    body: { symptoms: 'Dry itchy skin patches on elbows' }
  });
  assert.equal(aiRes.status, 200);
  assert.equal(aiRes.data.specialization, 'Dermatology');
  assert.equal(aiRes.data.status, 'Pending');
  assert.equal(aiRes.data.assignedDoctor, null);
});
