const jwt = require('jsonwebtoken')
const Task = require('../models/taskModel');
const TaskSheet = require('../models/taskSheetModel');

// Allows letters, numbers & special characters — but NOT only numbers
const ONLY_NUMBERS_REGEX = /^[0-9\s]+$/;

exports.create = async (req, res) => {
  try {
    const user = req.user;
    const name = (req.body.name || "").trim();

    if (!name) {
      return res.status(400).json({ success: false, error: 'Task name is required' });
    }
    if (ONLY_NUMBERS_REGEX.test(name)) {
      return res.status(400).json({ success: false, error: 'Task name cannot contain only numbers' });
    }

    const companyId = user.company ? user.company : user._id;

    const existingTask = await Task.findOne({ name, company: companyId });
    if (existingTask) {
      return res.status(409).json({ success: false, error: 'Task with this name already exists' });
    }

    const task = await Task.create({
      name,
      company: companyId
    });

    if (task) {
      return res.status(200).json({
        success: true,
        message: "Task Created Successfully",
      });
    }
  } catch (error) {
    if (error.name === 'ValidationError') {
      const msg = Object.values(error.errors)[0]?.message || error.message;
      return res.status(400).json({ success: false, error: msg });
    }
    res.status(500).json({ success: false, error: "Error while creating task: " + error.message });
  }
};

exports.showAll = async (req, res) => {
  try {
    const user = req.user;

    let page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    let skip = (page - 1) * limit;

    const { q } = req.query;

    let query = {};
    if (
      q !== undefined &&
      q !== null &&
      q.trim() !== "" &&
      q.trim().toLowerCase() !== "null" &&
      q.trim().toLowerCase() !== "undefined"
    ) {
      const searchRegex = new RegExp(q, "i");
      skip = 0;
      page = 1;
      query = {
        company: user.company ? user.company : user._id,
        $or: [
          { name: { $regex: searchRegex } },
        ],
      };
    } else {
      query = {
        company: user.company || user._id,
      };
    }

    const task = await Task.find(query)
      .skip(skip)
      .limit(limit)
      .sort({ createdAt: -1 })
      .lean();

    if (task.length === 0) {
      return res.status(404).json({ success: false, error: "No Task Found" });
    }

    const totalTasks = await Task.countDocuments(query);

    const totalPages = Math.ceil(totalTasks / limit);
    const hasNextPage = page < totalPages;
    const hasPrevPage = page > 1;

    res.status(200).json({
      success: true,
      task,
      pagination: {
        currentPage: page,
        totalPages,
        totalTasks,
        limit,
        hasNextPage,
        hasPrevPage,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: "Error while fetching the Tasks: " + error.message,
    });
  }
};

exports.update = async (req, res) => {
  try {
    const user = req.user;
    const name = (req.body.name || "").trim();

    if (!name) {
      return res.status(400).json({ success: false, error: 'Task name is required' });
    }
    if (ONLY_NUMBERS_REGEX.test(name)) {
      return res.status(400).json({ success: false, error: 'Task name cannot contain only numbers' });
    }

    const companyId = user.company ? user.company : user._id;

    // Duplicate check (ignore the same task)
    const existingTask = await Task.findOne({
      name,
      company: companyId,
      _id: { $ne: req.params.id },
    });
    if (existingTask) {
      return res.status(409).json({ success: false, error: 'Task with this name already exists' });
    }

    const task = await Task.findByIdAndUpdate(
      req.params.id,
      { name },
      { new: true, runValidators: true }
    );

    if (!task) {
      return res.status(404).json({ success: false, error: "Task not found" });
    }

    return res.status(200).json({
      success: true,
      message: "Task Updated Successfully"
    });
  } catch (error) {
    if (error.name === 'ValidationError') {
      const msg = Object.values(error.errors)[0]?.message || error.message;
      return res.status(400).json({ success: false, error: msg });
    }
    res.status(500).json({ success: false, error: "Error while Updating Task: " + error.message });
  }
};

exports.delete = async (req, res) => {
  try {
    const id = req.params.id;

    const task = await Task.findByIdAndDelete(id);
    await TaskSheet.deleteMany({ taskName: id });

    if (!task) {
      return res.status(404).json({ success: false, error: "Task not found" });
    }
    res.status(200).json({ success: true, message: "Task Deleted Successfully" });
  } catch (error) {
    res.status(500).json({ success: false, error: "Error while Deleting task: " + error.message });
  }
};