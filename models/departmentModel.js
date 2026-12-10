const mongoose = require('mongoose');

const departmentSchema = new mongoose.Schema({
    company: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Company'
    },
    name: {
        type: String,
        required: [true, 'Department name is required'],
        maxlength: [50, 'Department name cannot exceed 50 characters'],
        trim: true,
        validate: {
            // Allows letters, numbers & special characters — but NOT only numbers
            validator: function (value) {
                return !/^[0-9\s]+$/.test(value);
            },
            message: 'Department name cannot contain only numbers',
        },
    }
}, {
    timestamps: true,
});

// Same department name allowed in different companies, but not twice in the same company
departmentSchema.index({ name: 1, company: 1 }, { unique: true });

const Department = mongoose.model('Department', departmentSchema);

module.exports = Department;