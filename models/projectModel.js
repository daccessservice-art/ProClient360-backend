const mongoose = require('mongoose');

const PROJECT_CATEGORIES = [
    'Surveillance System',
    'CCTV System',
    'TA System',
    'Hajeri',
    'SmartFace',
    'ZKBioSecurity',
    'Access Control System',
    'Turnkey Project',
    'Alleviz',
    'CafeLive',
    'WorksJoy',
    'WorksJoy Blu',
    'Fire Alarm System',
    'Fire Hydrant System',
    'IDS',
    'AI Face Machines',
    'Entrance Automation',
    'Guard Tour System',
    'Home Automation',
    'IP PA and Communication System',
    'CRM',
    'KMS',
    'VMS',
    'PMS',
    'Boom Barrier System',
    'Tripod System',
    'Flap Barrier System',
    'EPBX System',
    'CMS',
    'Lift Eliviter System',
    'AV6',
    'Walky Talky System',
    'Device Management System',
    'VisionIQ',
    'CineMind',
    'Extracto',
    'Virtual Agent',
    'LAN Cabling Activity'
];

const projectSchema = new mongoose.Schema({
    custId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Customer',
    },
    // ✅ NEW: Adhoc project → customer is typed manually (optional), custId stays null
    isAdhoc: {
        type: Boolean,
        default: false,
    },
    adhocCustomerName: {
        type: String,
        trim: true,
        maxlength: [200, 'Customer name cannot exceed 200 characters'],
        default: '',
    },
    createdBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Employee',
    },
    name: {
        type: String,
        required: [true, 'Project name is required'],
        maxlength: [1000, 'Project name cannot exceed 1000 characters'],
    },
    company: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Company'
    },
    purchaseOrderNo: {
        type: String,
        required: [true, 'Purchase order number is required'],
        unique: [true, 'A project with this purchase order number already exists'],
        trim: true,
        maxlength: 200,
    },
    purchaseOrderDate: {
        type: Date,
        required: [true, 'Purchase order date is required'],
        default: Date.now(),
    },
    purchaseOrderValue: {
        type: Number,
        required: [true, 'Purchase order value is required'],
        min: [0, 'Purchase order value cannot be less than 0'],
    },
    // ─── REMOVED enum: allows predefined + custom categories ───
    category: {
        type: String,
        required: [true, 'Category is required'],
        trim: true,
        maxlength: [200, 'Category cannot exceed 200 characters'],
    },
    Address: {
        add: {
            type: String,
            maxlength: [500, 'Address cannot exceed 500 characters'],
        },
        city: {
            type: String,
            maxLength: [50, 'City cannot exceed 50 characters'],
        },
        state: {
            type: String,
            maxLength: [50, 'State cannot exceed 50 characters'],
        },
        country: {
            type: String,
            maxLength: [50, 'Country cannot exceed 50 characters'],
        },
        pincode: {
            type: Number,
            maxLength: [6, 'Pincode cannot exceed 6 digits'],
        },
    },
    retention: {
        type: Number,
        min: [0, 'Retention Percentage cannot be less than 0'],
        max: [100, 'Retention Percentage cannot exceed 100'],
    },
    retentionDays: {
        type: Number,
        default: 0,
        min: [0, 'Retention Days cannot be negative']
    },
    startDate: {
        type: Date,
        required: [true, 'Start date is required'],
    },
    endDate: {
        type: Date,
        required: [true, 'End date is required'],
    },
    // ✅ NEW: actual date when the project was really completed
    actualCompletionDate: {
        type: Date,
        default: null,
    },
    advancePay: {
        type: Number,
        required: [true, 'Advance payment percentage is required'],
        min: [0, 'Advance payment percentage cannot be less than 0'],
        max: [100, 'Advance payment percentage cannot exceed 100'],
    },
    payAgainstDelivery: {
        type: Number,
        required: [true, 'Payment against delivery percentage is required'],
        min: [0, 'Payment against delivery percentage cannot be less than 0'],
        max: [100, 'Payment against delivery percentage cannot exceed 100'],
    },
    payAfterCompletion: {
        type: Number,
        required: [1, 'Payment after completion percentage is required'],
        min: [0, 'Payment after completion percentage cannot be less than 0'],
        max: [100, 'Payment after completion percentage cannot exceed 100'],
    },
    remark: {
        type: String,
        maxlength: [200, 'Remark cannot exceed 200 characters'],
        lowercase: true,
    },
    projectStatus: {
        type: String,
        required: [true, 'Project status is required'],
        enum: ['Upcoming', 'Inprocess', 'Completed'],
        default: 'Upcoming'
    },
    completeLevel: {
        type: Number,
        required: [true, 'Completion level is required'],
        min: [0, 'Completion level cannot be less than 0'],
        max: [100, 'Completion level cannot exceed 100'],
        default: 0
    },
    POCopy: {
        type: String,
    },
    completionCertificate: {
        type: String,
    },
    warrantyCertificate: {
        type: String,
    },
    warrantyStartDate: {
        type: Date,
    },
    warrantyMonths: {
        type: Number,
        min: [0, 'Warranty months cannot be negative'],
    },

    // ✅ NEW: Project approval (only "Director Customer Delight" can approve)
    // default 'Approved' so all OLD projects keep working; new projects are created as 'Pending'
    approvalStatus: {
        type: String,
        enum: ['Pending', 'Approved', 'Rejected'],
        default: 'Approved',
    },
    approvedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Employee',
        default: null,
    },
    approvedAt: {
        type: Date,
        default: null,
    },
    approvalRemark: {
        type: String,
        maxlength: [500, 'Approval remark cannot exceed 500 characters'],
        default: '',
    },
    rejectionReason: {
        type: String,
        maxlength: [500, 'Rejection reason cannot exceed 500 characters'],
        default: '',
    },
}, {
    timestamps: true,
});

const Project = mongoose.model('Project', projectSchema);

// ✅ Default export = Model (all existing requires still work)
module.exports = Project;

// ✅ Categories available as property if needed
module.exports.PROJECT_CATEGORIES = PROJECT_CATEGORIES;

// ✅ NEW: Adhoc projects have no custId. Put the typed name in custId.custName of the
// API response, so every screen that shows project.custId.custName keeps working.
// Use only on plain objects (.lean() / .toObject()), never on a document you will save.
module.exports.fillAdhocCustomer = (project) => {
    if (project && project.isAdhoc) {
        project.custId = { custName: project.adhocCustomerName || 'Adhoc Project' };
    }
    return project;
};