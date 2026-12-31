const mongoose= require('mongoose');
const Schema = mongoose.Schema;

// ✅ NEW — where the engineer was when he submitted the work form
const submitLocationSchema = new Schema({
    lat: Number,
    lng: Number,
    accuracy: Number,          // metres
    address: { type: String, default: "" },
    capturedAt: Date,          // GPS time
    source: { type: String, enum: ['form', 'tracking'] }, // form = sent by app form, tracking = last live point
}, { _id: false });

const serviceActionSchema = new Schema({
    service:{
        type: mongoose.Schema.Types.ObjectId,
        ref: "Service"
    },
    action: {
        type: String,
        maxlength: [500, 'Action cannot exceed 500 characters'],
        lowercase: true,
    },
    actionBy:{
        type: mongoose.Schema.Types.ObjectId,
        ref: "Employee"
    },
    startTime: {
        type: Date,
        required: false,
    },
    actionStatus:{
        type: String,
        enum: ['Pending', 'Inprogress', 'Completed', 'Stuck'],
        default: 'Pending',
        required: true,
    },
    suggestion: {
  type: String,
  maxlength: [500, "Suggestion cannot exceed 500 characters"],
  default: "",
},
tentativeNextVisitDate: {
  type: Date,
  default: null,
},
    endTime: {
        type: Date,
        required: false,
        validate: {
            validator: function(value) {
                // Check if endTime is greater than startTime
                return this.startTime ? value >= this.startTime : true;
            },
            message: 'endTime must be greater than startTime.'
        }
    },
    // ✅ NEW — hidden from old APIs (select: false), only the manager API reads it
    submitLocation: {
        type: submitLocationSchema,
        select: false,
    },
});

const ServiceAction = mongoose.model('ServiceAction', serviceActionSchema);

module.exports = ServiceAction;