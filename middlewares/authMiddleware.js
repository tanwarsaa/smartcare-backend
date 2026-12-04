const jwt = require('jsonwebtoken');
const User = require('../models/User');

const isDoctorVerified = (user) => {
  if (!user || user.role !== 'doctor') return false;
  if (user.accountStatus === 'suspended' || user.verificationStatus === 'suspended') return false;
  if (user.verificationStatus === 'rejected') return false;
  return user.verificationStatus === 'approved' && user.isVerified === true;
};

// 1. Token Check Middleware
const protect = async (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    try {
      const token = authHeader.split(' ')[1];
      const decoded = jwt.verify(token, process.env.JWT_SECRET || "JWT_SECRET_KEY");
      const user = await User.findById(decoded.id).select('-password');

      if (!user) {
        return res.status(401).json({ error: 'Not authorized, user not found' });
      }

      if (user.accountStatus === 'suspended' || user.verificationStatus === 'suspended') {
        return res.status(403).json({
          error: 'Your account has been suspended by an administrator.'
        });
      }

      req.user = {
        id: user._id.toString(),
        _id: user._id,
        role: user.role,
        name: user.name,
        email: user.email || null,
        specialization: user.specialization || null,
        medicalRegistrationNumber: user.medicalRegistrationNumber || null,
        verificationStatus: user.verificationStatus || (user.role === 'doctor' ? 'pending' : 'approved'),
        isVerified: user.role === 'doctor' ? Boolean(user.isVerified) : true,
        accountStatus: user.accountStatus || 'active'
      };
      next();
    } catch (error) {
      return res.status(401).json({ error: 'Not authorized, token validation failed' });
    }
  } else {
    return res.status(401).json({ error: 'No token found, access denied' });
  }
};

// 2. Role Check Middleware (RBAC) + Verified Doctor Enforcement
const authorizeRoles = (...roles) => {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Role (${req.user?.role || 'unknown'}) is not authorized to access this resource`
      });
    }

    if (req.user.role === 'doctor' && !isDoctorVerified(req.user)) {
      return res.status(403).json({
        error: 'Access denied. Only verified doctors can access doctor features and patient data.',
        verificationStatus: req.user.verificationStatus || 'pending'
      });
    }

    next();
  };
};

// 3. Explicit Verified Doctor Check Middleware
const requireVerifiedDoctor = (req, res, next) => {
  if (!req.user || req.user.role !== 'doctor' || !isDoctorVerified(req.user)) {
    return res.status(403).json({
      error: 'Access denied. Only verified doctors can access doctor features and patient data.',
      verificationStatus: req.user?.verificationStatus || 'pending'
    });
  }
  next();
};

module.exports = { protect, authorizeRoles, requireVerifiedDoctor, isDoctorVerified };
