const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');

const User = require('../models/User');
const SystemConfig = require('../models/SystemConfig');
const SymptomReport = require('../models/SymptomReport');
const Appointment = require('../models/Appointment');
const ChatMessage = require('../models/ChatMessage');
const MedicalFile = require('../models/MedicalFile');
const Prescription = require('../models/Prescription');
const Emergency = require('../models/Emergency');

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const DEFAULT_STORE_PATH = path.join(DATA_DIR, 'smartcare_store.json');

const COLLECTIONS = [
  'User',
  'SystemConfig',
  'SymptomReport',
  'Appointment',
  'ChatMessage',
  'MedicalFile',
  'Prescription',
  'Emergency'
];

let activeStorePath = DEFAULT_STORE_PATH;
let localStoreEnabled = false;
let state = null;

const createEmptyState = () => {
  const empty = {};
  for (const name of COLLECTIONS) empty[name] = [];
  return empty;
};

const loadState = () => {
  fs.mkdirSync(path.dirname(activeStorePath), { recursive: true });
  if (!fs.existsSync(activeStorePath)) {
    state = createEmptyState();
    fs.writeFileSync(activeStorePath, JSON.stringify(state, null, 2), 'utf8');
    return state;
  }
  try {
    const raw = fs.readFileSync(activeStorePath, 'utf8');
    const parsed = raw ? JSON.parse(raw) : {};
    state = createEmptyState();
    for (const name of COLLECTIONS) {
      if (Array.isArray(parsed[name])) state[name] = parsed[name];
    }
  } catch (_err) {
    state = createEmptyState();
  }
  return state;
};

const persistState = () => {
  if (!state) return;
  fs.mkdirSync(path.dirname(activeStorePath), { recursive: true });
  const tmpPath = `${activeStorePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmpPath, activeStorePath);
};

const getByPath = (obj, dotPath) => {
  if (!obj || typeof dotPath !== 'string') return undefined;
  return dotPath.split('.').reduce((acc, part) => (acc == null ? undefined : acc[part]), obj);
};

const setByPath = (obj, dotPath, value) => {
  const parts = dotPath.split('.');
  let curr = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (!curr[parts[i]] || typeof curr[parts[i]] !== 'object') {
      curr[parts[i]] = {};
    }
    curr = curr[parts[i]];
  }
  curr[parts[parts.length - 1]] = value;
};

const idEquals = (a, b) => {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return String(a) === String(b);
};

const matchesQuery = (doc, query = {}) => {
  for (const [key, val] of Object.entries(query)) {
    if (key === '$or') {
      if (!Array.isArray(val) || !val.some((sub) => matchesQuery(doc, sub))) return false;
      continue;
    }
    if (key === '$and') {
      if (!Array.isArray(val) || !val.every((sub) => matchesQuery(doc, sub))) return false;
      continue;
    }

    const docVal = getByPath(doc, key);

    if (val && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date) && !(val instanceof mongoose.Types.ObjectId)) {
      if ('$in' in val) {
        const allowed = val.$in.map((v) => String(v));
        if (docVal == null || !allowed.includes(String(docVal))) return false;
        continue;
      }
      if ('$ne' in val) {
        if (val.$ne === null) {
          if (docVal == null) return false;
        } else if (docVal != null && String(docVal) === String(val.$ne)) {
          return false;
        }
        continue;
      }
      if ('$exists' in val) {
        const exists = docVal !== undefined;
        if (exists !== Boolean(val.$exists)) return false;
        continue;
      }
    }

    if (val === null) {
      if (docVal !== null && docVal !== undefined) return false;
      continue;
    }

    if (docVal == null || String(docVal) !== String(val)) {
      return false;
    }
  }
  return true;
};

const applySelect = (doc, selectSpec) => {
  if (!doc || !selectSpec) return { ...doc };
  const copy = { ...doc };
  const tokens = String(selectSpec).trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return copy;

  const isExclusion = tokens.every((t) => t.startsWith('-'));
  if (isExclusion) {
    for (const t of tokens) {
      delete copy[t.slice(1)];
    }
    return copy;
  }

  const projected = { _id: copy._id };
  for (const t of tokens) {
    if (!t.startsWith('-') && copy[t] !== undefined) {
      projected[t] = copy[t];
    }
  }
  return projected;
};

const attachMethods = (modelName, doc) => {
  if (!doc) return null;
  const wrapped = { ...doc };
  Object.defineProperty(wrapped, 'toObject', {
    enumerable: false,
    configurable: true,
    value: () => ({ ...doc })
  });
  if (modelName === 'User') {
    Object.defineProperty(wrapped, 'comparePassword', {
      enumerable: false,
      configurable: true,
      value: async (enteredPassword) => bcrypt.compare(enteredPassword, doc.password || '')
    });
  }
  return wrapped;
};

const applyPopulate = (doc, populateSpecs) => {
  if (!doc || !populateSpecs.length) return doc;
  const copy = { ...doc };
  for (const spec of populateSpecs) {
    const pathName = typeof spec === 'string' ? spec : spec.path;
    const selectFields = typeof spec === 'object' ? spec.select : null;
    if (!pathName) continue;
    const refId = copy[pathName];
    if (!refId) continue;

    // Currently Appointments populate patient & doctor from User
    const target = (state.User || []).find((u) => idEquals(u._id, refId));
    if (target) {
      copy[pathName] = applySelect(target, selectFields || '-password');
    }
  }
  return copy;
};

const makeQueryChain = (modelName, resolveRaw, isSingle = false) => {
  let selectSpec = null;
  let sortSpec = null;
  const populateSpecs = [];

  const execute = async () => {
    let result = await resolveRaw();
    if (isSingle) {
      if (!result) return null;
      let processed = applyPopulate(result, populateSpecs);
      processed = applySelect(processed, selectSpec);
      return attachMethods(modelName, processed);
    }

    let list = Array.isArray(result) ? [...result] : [];
    if (sortSpec && typeof sortSpec === 'object') {
      const entries = Object.entries(sortSpec);
      list.sort((a, b) => {
        for (const [field, dir] of entries) {
          const av = a[field] ? new Date(a[field]).getTime() || a[field] : 0;
          const bv = b[field] ? new Date(b[field]).getTime() || b[field] : 0;
          if (av !== bv) return dir < 0 ? (bv > av ? 1 : -1) : (av > bv ? 1 : -1);
        }
        return 0;
      });
    }

    return list.map((item) => {
      let processed = applyPopulate(item, populateSpecs);
      processed = applySelect(processed, selectSpec);
      return attachMethods(modelName, processed);
    });
  };

  const chain = {
    select(spec) {
      selectSpec = spec;
      return chain;
    },
    sort(spec) {
      sortSpec = spec;
      return chain;
    },
    populate(spec) {
      if (spec) populateSpecs.push(spec);
      return chain;
    },
    then(resolve, reject) {
      return execute().then(resolve, reject);
    },
    catch(reject) {
      return execute().catch(reject);
    }
  };

  return chain;
};

const prepareNewDocument = async (modelName, rawData) => {
  const now = new Date().toISOString();
  const data = rawData && typeof rawData.toObject === 'function'
    ? rawData.toObject()
    : { ...rawData };

  const _id = data._id ? String(data._id) : new mongoose.Types.ObjectId().toString();
  const doc = { ...data, _id };

  if (modelName === 'User') {
    doc.email = typeof doc.email === 'string' ? doc.email.trim().toLowerCase() : doc.email;
    doc.name = typeof doc.name === 'string' ? doc.name.trim() : doc.name;
    doc.role = doc.role || 'patient';

    if ((state.User || []).some((u) => u.email === doc.email)) {
      const err = new Error('Duplicate email');
      err.code = 11000;
      throw err;
    }
    if (doc.role === 'admin' && (state.User || []).some((u) => u.role === 'admin')) {
      const err = new Error('Duplicate admin');
      err.code = 11000;
      throw err;
    }

    if (doc.password && !String(doc.password).startsWith('$2')) {
      const salt = await bcrypt.genSalt(12);
      doc.password = await bcrypt.hash(doc.password, salt);
    }

    if (doc.verificationStatus === undefined) {
      doc.verificationStatus = doc.role === 'doctor' ? 'pending' : 'approved';
    }
    if (doc.isVerified === undefined) {
      doc.isVerified = doc.role !== 'doctor';
    }
    doc.accountStatus = doc.accountStatus || 'active';
    if (doc.verificationMethod === undefined) {
      doc.verificationMethod = doc.role === 'doctor' ? 'pending' : 'not_applicable';
    }
    doc.supportingDocuments = Array.isArray(doc.supportingDocuments)
      ? doc.supportingDocuments.map((sd) => ({
          _id: sd._id ? String(sd._id) : new mongoose.Types.ObjectId().toString(),
          uploadedAt: sd.uploadedAt || now,
          ...sd
        }))
      : [];
    doc.registryVerification = doc.registryVerification || {
      status: 'not_checked',
      registrySource: null,
      registryCode: null,
      matchedName: null,
      matchedCredential: null,
      details: null,
      checkedAt: null
    };
    doc.reviewNotes = doc.reviewNotes || '';
    doc.createdAt = doc.createdAt || now;
  } else if (modelName === 'SystemConfig') {
    if ((state.SystemConfig || []).some((c) => c.key === doc.key)) {
      const err = new Error('Duplicate config key');
      err.code = 11000;
      throw err;
    }
    doc.lockedAt = doc.lockedAt || now;
  } else if (modelName === 'SymptomReport') {
    doc.specialization = doc.specialization || 'General Physician';
    doc.assignedDoctor = doc.assignedDoctor ? String(doc.assignedDoctor) : null;
    doc.patientId = doc.patientId ? String(doc.patientId) : doc.patientId;
    doc.status = doc.status || 'Pending';
    doc.createdAt = doc.createdAt || now;
    doc.updatedAt = now;
  } else if (modelName === 'Appointment') {
    doc.patient = doc.patient ? String(doc.patient) : doc.patient;
    doc.doctor = doc.doctor ? String(doc.doctor) : doc.doctor;
    doc.status = doc.status || 'Pending';
    doc.createdAt = doc.createdAt || now;
  } else if (modelName === 'ChatMessage') {
    doc.caseId = doc.caseId ? String(doc.caseId) : doc.caseId;
    doc.senderId = doc.senderId ? String(doc.senderId) : doc.senderId;
    doc.createdAt = doc.createdAt || now;
  } else if (modelName === 'MedicalFile') {
    doc.caseId = doc.caseId ? String(doc.caseId) : doc.caseId;
    doc.patientId = doc.patientId ? String(doc.patientId) : doc.patientId;
    doc.description = doc.description || '';
    doc.uploadedAt = doc.uploadedAt || now;
  } else if (modelName === 'Prescription') {
    doc.caseId = doc.caseId ? String(doc.caseId) : doc.caseId;
    doc.patientId = doc.patientId ? String(doc.patientId) : doc.patientId;
    doc.doctorId = doc.doctorId ? String(doc.doctorId) : doc.doctorId;
    doc.createdAt = doc.createdAt || now;
    doc.updatedAt = now;
  } else if (modelName === 'Emergency') {
    doc.patientId = doc.patientId ? String(doc.patientId) : null;
    doc.status = doc.status || 'Pending';
    doc.createdAt = doc.createdAt || now;
    doc.updatedAt = now;
  }

  return doc;
};

const applyUpdateToDoc = (doc, update) => {
  const updated = { ...doc };
  const setFields = update && update.$set ? update.$set : update;
  if (setFields && typeof setFields === 'object') {
    for (const [k, v] of Object.entries(setFields)) {
      if (k.startsWith('$')) continue;
      if (k.includes('.')) {
        setByPath(updated, k, v);
      } else {
        updated[k] = v;
      }
    }
  }
  updated.updatedAt = new Date().toISOString();
  return updated;
};

const patchModel = (Model, modelName) => {
  Model.find = (query = {}) =>
    makeQueryChain(
      modelName,
      async () => (state[modelName] || []).filter((doc) => matchesQuery(doc, query)),
      false
    );

  Model.findOne = (query = {}) =>
    makeQueryChain(
      modelName,
      async () => (state[modelName] || []).find((doc) => matchesQuery(doc, query)) || null,
      true
    );

  Model.findById = (id) =>
    makeQueryChain(
      modelName,
      async () => (state[modelName] || []).find((doc) => idEquals(doc._id, id)) || null,
      true
    );

  Model.countDocuments = async (query = {}) =>
    (state[modelName] || []).filter((doc) => matchesQuery(doc, query)).length;

  Model.create = async (input) => {
    if (Array.isArray(input)) {
      const created = [];
      for (const item of input) {
        const doc = await prepareNewDocument(modelName, item);
        state[modelName].push(doc);
        created.push(attachMethods(modelName, doc));
      }
      persistState();
      return created;
    }
    const doc = await prepareNewDocument(modelName, input);
    state[modelName].push(doc);
    persistState();
    return attachMethods(modelName, doc);
  };

  Model.findOneAndUpdate = (query = {}, update = {}, options = {}) =>
    makeQueryChain(
      modelName,
      async () => {
        const list = state[modelName] || [];
        const idx = list.findIndex((doc) => matchesQuery(doc, query));
        if (idx === -1) return null;
        const previous = list[idx];
        const nextDoc = applyUpdateToDoc(previous, update);
        list[idx] = nextDoc;
        persistState();
        return options.new === false ? previous : nextDoc;
      },
      true
    );

  Model.findByIdAndUpdate = (id, update = {}, options = {}) =>
    makeQueryChain(
      modelName,
      async () => {
        const list = state[modelName] || [];
        const idx = list.findIndex((doc) => idEquals(doc._id, id));
        if (idx === -1) return null;
        const previous = list[idx];
        const nextDoc = applyUpdateToDoc(previous, update);
        list[idx] = nextDoc;
        persistState();
        return options.new === false ? previous : nextDoc;
      },
      true
    );
};

let savePatched = false;

const enableLocalStore = (storePath = DEFAULT_STORE_PATH) => {
  activeStorePath = storePath;
  loadState();

  const models = {
    User,
    SystemConfig,
    SymptomReport,
    Appointment,
    ChatMessage,
    MedicalFile,
    Prescription,
    Emergency
  };

  for (const [name, Model] of Object.entries(models)) {
    patchModel(Model, name);
  }

  if (!savePatched) {
    const origSave = mongoose.Model.prototype.save;
    mongoose.Model.prototype.save = async function (...args) {
      if (!localStoreEnabled) {
        return origSave.apply(this, args);
      }
      const modelName = this.constructor?.modelName;
      if (!modelName || !state[modelName]) {
        return origSave.apply(this, args);
      }
      const list = state[modelName];
      const existingIdx = list.findIndex((d) => idEquals(d._id, this._id));
      if (existingIdx !== -1) {
        const nextDoc = applyUpdateToDoc(list[existingIdx], this.toObject());
        list[existingIdx] = nextDoc;
        persistState();
        return attachMethods(modelName, nextDoc);
      }
      const doc = await prepareNewDocument(modelName, this);
      list.push(doc);
      persistState();
      this._id = doc._id;
      return this;
    };
    savePatched = true;
  }

  localStoreEnabled = true;
  return activeStorePath;
};

const isLocalStoreEnabled = () => localStoreEnabled;

module.exports = {
  enableLocalStore,
  isLocalStoreEnabled,
  DEFAULT_STORE_PATH
};
