const jwt = require('jsonwebtoken');

const generateToken = (id, role, name, specialization = null) => {
  return jwt.sign(
    { id, role, name, specialization }, 
    process.env.JWT_SECRET || "JWT_SECRET_KEY", 
    { expiresIn: '1d' }
  );
};

module.exports = generateToken;