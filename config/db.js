const mongoose = require('mongoose');
const { enableLocalStore, isLocalStoreEnabled } = require('./localStore');

let storageMode = 'initializing';

const connectDB = async () => {
  if (process.env.USE_LOCAL_STORAGE === 'true') {
    const storePath = enableLocalStore();
    storageMode = 'localstorage';
    console.log(`💾 Using Local JSON Storage (${storePath})`);
    return;
  }

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    const storePath = enableLocalStore();
    storageMode = 'localstorage';
    console.log(`💾 No MONGO_URI configured. Using Local JSON Storage (${storePath})`);
    return;
  }

  try {
    const conn = await mongoose.connect(mongoUri, {
      serverSelectionTimeoutMS: 4000
    });
    storageMode = 'mongodb';
    console.log(`📡 MongoDB Connected: ${conn.connection.host}`);
  } catch (error) {
    const storePath = enableLocalStore();
    storageMode = 'localstorage';
    console.warn(`⚠️ MongoDB unavailable (${error.message}). Running on Local JSON Storage (${storePath}).`);
  }
};

connectDB.getStorageMode = () => {
  if (mongoose.connection.readyState === 1) return 'MongoDB';
  if (isLocalStoreEnabled()) return 'Local JSON Storage';
  return storageMode;
};

connectDB.isStorageReady = () => {
  return mongoose.connection.readyState === 1 || isLocalStoreEnabled();
};

module.exports = connectDB;
