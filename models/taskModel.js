const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const taskSchema = new Schema({

  name: {
    type: String,
    required: [true, 'Task name is required'],
    trim: true,
    maxlength: [2000, 'Task name cannot exceed 2000 characters'],
    validate: {
      // Allows letters, numbers & special characters — but NOT only numbers
      validator: function (value) {
        return !/^[0-9\s]+$/.test(value);
      },
      message: 'Task name cannot contain only numbers',
    },
  },
  company: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Company',
    required: true
  },

}, {
  timestamps: true,
});

// Same task name allowed in different companies, but not twice in the same company
taskSchema.index({ name: 1, company: 1 }, { unique: true });

const Task = mongoose.model('Task', taskSchema);

module.exports = Task;