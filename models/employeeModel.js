const mongoose = require('mongoose');

// ✅ NEW: one skill of an employee, rated by HR from 1 to 10
const employeeSkillSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Skill name is required'],
    trim: true,
    maxlength: [60, 'Skill name cannot exceed 60 characters'],
  },
  // normalized name used for matching / AI ("Node.JS " -> "node.js")
  key: {
    type: String,
    required: true,
    trim: true,
    lowercase: true,
  },
  rating: {
    type: Number,
    required: [true, 'Skill rating is required'],
    min: [1, 'Skill rating must be at least 1'],
    max: [10, 'Skill rating cannot be more than 10'],
    validate: {
      validator: Number.isInteger,
      message: 'Skill rating must be a whole number',
    },
  },
  notes: {
    type: String,
    trim: true,
    maxlength: [200, 'Skill notes cannot exceed 200 characters'],
    default: '',
  },
  updatedAt: {
    type: Date,
    default: Date.now,
  },
  // HR employee or company who last rated this skill
  updatedBy: {
    type: mongoose.Schema.Types.ObjectId,
  },
}, { _id: false });


const employeeSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Employee name is required'],
    trim: true,
    maxlength: [100, 'Employee name cannot exceed 100 characters'],
  },
  department:{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Department',
    required:[true, 'Department is required'],
  },
  company:{
    type: mongoose.Schema.Types.ObjectId,
    ref:'Company',
    required:true
  },
  mobileNo: {
    type: String,
    required: [true, 'Mobile number is required'],
    unique: [true, 'An employee with this mobile number already exists'],
    trim: true,
    maxlength: [10, 'Mobile number cannot exceed 10 digits'],
    match: [/^\d{10}$/, 'Please enter a valid 10 digit mobile number'],
  },
  hourlyRate: {
    type: Number,
    required: [true, 'Hourly rate is required'],
    min: [0, 'Hourly rate cannot be less than 0'],
  },
  designation: {
    type: mongoose.Schema.Types.ObjectId,
    ref:'Designation',
    required: [true, 'Designation is required'],
  },
  email: {
    type: String,
    required: [true, 'Email is required'],
    unique: [true, 'An employee with this email already exists'],
    trim:true,
    match: /^[\w-\.]+@([\w-]+\.)+[\w-]{2,4}$/
},
  password: {
    type: String,
    required: true,
  },
  gender:{
    type: String,
    required: [true, 'Gender is required'],
    enum:{
      values: ["male","female", "other"],
      message: 'Gender must be either male, female, or other'
    }
  },
  profilePic:{
    type: String,
    default:"",
  },
  fcmToken:{
    type: String,
    default:"",
  },
  performance: [
    {
      year: {
        type: Number,
        default: () => new Date().getFullYear()
      },
      month: {
        type: Number,
        default: () => new Date().getMonth() + 1
      },
      performance: {
        type: Number,
        default: 50
      }
    }
  ],
  newUser: {
    type: Boolean,
    default: true,
  },
  target: {
    type: Number,
    default: 0,
  },
  // ✅ NEW: skills set by HR (1–10). Used by skill matcher / future AI suggestions.
  skills: {
    type: [employeeSkillSchema],
    default: [],
  },
}, {
  timestamps: true,
});

// ✅ NEW: fast lookup of employees by skill inside a company
employeeSchema.index({ company: 1, 'skills.key': 1 });


const Employee = mongoose.model('Employee', employeeSchema);

module.exports = Employee;