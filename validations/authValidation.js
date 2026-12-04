const { z } = require('zod');

const registerValidation = z.object({
  name: z.string().trim().min(3, "Name must be at least 3 characters long"),
  email: z.string().trim().email("Invalid email format").toLowerCase(),
  password: z.string().min(6, "Password must be at least 6 characters long"),
  role: z.enum(['patient', 'doctor']),
  specialization: z.string().trim().optional(),
  medicalRegistrationNumber: z.string().trim().optional()
});

const doctorApplicationFieldsValidation = z.object({
  specialization: z.string().trim().min(2, "Medical specialization is required for doctors"),
  medicalRegistrationNumber: z
    .string()
    .trim()
    .min(4, "Medical registration number must be at least 4 characters")
    .max(50, "Medical registration number must not exceed 50 characters")
    .regex(/^[A-Za-z0-9\-\/\s]+$/, "Medical registration number contains invalid characters")
});

const adminSetupValidation = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").optional(),
  email: z.string().trim().email("Invalid email format").toLowerCase(),
  password: z.string().min(8, "Admin password must be at least 8 characters long")
});

const loginValidation = z.object({
  email: z.string().trim().email("Invalid email format").toLowerCase(),
  password: z.string().min(1, "Password is required")
});

module.exports = {
  registerValidation,
  doctorApplicationFieldsValidation,
  adminSetupValidation,
  loginValidation
};
