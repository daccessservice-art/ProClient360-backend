const bcrypt = require('bcrypt');

const { ObjectId } = require("mongodb");
const Employee = require('../models/employeeModel');
const Project = require('../models/projectModel');
const Company = require('../models/companyModel');
const Admin = require('../models/adminModel');
const EmployeeHistory = require('../models/employeeHistoryModel');
const TaskSheet = require('../models/taskSheetModel');
const Service = require('../models/serviceModel');
const { newUserMail } = require('../mailsService/newEmpCreation');
// ✅ NEW: employee skills (HR rating 1–10) + matcher for future AI suggestions
const {
  normalizeSkills,
  skillsToText,
  getCompanySkills,
  findBestEmployeesForSkills,
  suggestEmployeesForText,
} = require('../services/skillMatcher');

// ✅ FIXED: Removed status filter - Employee model doesn't have status field
// ✅ FIXED: Removed stray "hourlyrate" word that was causing the error
exports.getAllEmployees = async (req, res) => {
  try {
    const user = req.user;
    
    console.log('Fetching all employees for company:', user.company || user._id);
    
    const employees = await Employee.find({
      company: user.company ? user.company : user._id,
    }).select('_id name email role department');
    
    console.log('Found employees:', employees.length);
    
    res.status(200).json({
      success: true,
      employees
    });
  } catch (error) {
    console.error('Error fetching all employees:', error);
    res.status(500).json({
      success: false,
      error: "Error fetching employees: " + error.message
    });
  }
};

// ✅ NEW: Lightweight dropdown endpoint - returns only _id and name
exports.getEmployeesForDropdown = async (req, res) => {
  try {
    const user = req.user;
    
    console.log('Fetching employees for dropdown - Company:', user.company || user._id);
    
    const employees = await Employee.find({
      company: user.company ? user.company : user._id,
    })
    .select('_id name')
    .sort({ name: 1 }) // Sort alphabetically
    .lean();
    
    console.log('Dropdown employees found:', employees.length);
    
    res.status(200).json({
      success: true,
      employees
    });
  } catch (error) {
    console.error('Error fetching employees for dropdown:', error);
    res.status(500).json({
      success: false,
      error: "Error fetching employees: " + error.message
    });
  }
};

exports.showAll = async (req, res) => {
  try {
    const user = req.user;

    let page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    let skip = (page - 1) * limit;

    const { q }= req.query;


    const searchRegex = new RegExp(q, 'i');
    let query = {};
    if(q !== undefined &&
    q !== null &&
    q.trim() !== "" &&
    q.trim().toLowerCase() !== "null" &&
    q.trim().toLowerCase() !== "undefined"){
      
      skip = 0;
      page = 1;
      query = {
        company: user.company || user._id,
        $or: [
          { name: { $regex: searchRegex } },
          { email: { $regex: searchRegex } },
          { mobileNo: { $regex: searchRegex } }
        ]
      };
    }else{
      query = { company: user.company ? user.company : user._id };
    }


    const employees = await Employee.find(query, { password: 0 })
      .skip(skip)
      .limit(limit)
      .populate('department', 'name')
      .populate('designation', 'name')
      .sort({ createdAt: -1 })
      .lean();

    if (employees.length <= 0) {
      return res.status(404).json({success:false, error: "No employees found" });
    }

    const totalRecords = await Employee.countDocuments(query);
    const totalPages = Math.ceil(totalRecords / limit);
    const hasNextPage = page < totalPages;
    const hasPrevPage = page > 1;

    res.status(200).json({
      success: true,
      employees,
      pagination: {
        currentPage: page,
        totalPages,
        totalRecords,
        limit,
        hasNextPage,
        hasPrevPage,
      },
    });
  } catch (error) {
    res.status(500).json({ error: "Error while fetching employees: " + error.message });
  }
};

exports.getEmployee = async (req, res)=>{
  try {
    const {id}= req.params;
    const user=req.user;
    const employee = await Employee.find({company:user.company?user.company:user._id, department:id},{ password: 0 });
    if(!employee){
      return res.status(404).json({success:false,error:"Employee not found"});
    }
    res.status(200).json({employee, success:true});
  } catch (error) {
    res.status(500).json({error:"Error in getting employee: "+error.message});
  }
};

exports.search = async (req, res) => {
  try {
    const user=req.user;
    const query = req.query.search;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const skip = (page - 1) * limit;

    const filter = {
      company: user.company ? user.company : user._id,
      $or: [
        { name: { $regex: query, $options: 'i' } },
        { email: { $regex: query, $options: 'i' } }
      ]
    };

    const employees = await Employee.find(filter,{ password: 0 })
      .skip(skip)
      .limit(limit);

    if (employees.length <= 0) {
      return res.status(400).json({ error: "No employees found" });
    }

    const totalRecords = await Employee.countDocuments(filter);
    res.status(200).json({
      employees,
      currentPage: page,
      totalPages: Math.ceil(totalRecords / limit),
      totalRecords
    });
  } catch (error) {
    res.status(500).json({ error: "Error while searching employees: " + error.message });
  }
};

exports.dashboard = async (req, res) => {
  try {
    const user=req.user;
    const employeeData = await Employee.findById(user._id).select('target hourlyRate').lean();
    const uniqueProjectIds = await TaskSheet.distinct("project", { company: user.company, employees:user._id});
    const assignedTasks= await TaskSheet.find({company:user.company, employees:user._id, taskStatus:'upcomming'}).populate('taskName','name');
    const inprocessTasks= await TaskSheet.find({company:user.company, employees:user._id, taskStatus:'inprocess'}).populate('taskName','name');

    const assignedProgects = await Project.find({
      _id: { $in: uniqueProjectIds },
      projectStatus: 'Upcoming'
    });

    const inProcessProjects = await Project.find({
      _id: { $in: uniqueProjectIds },
      projectStatus: 'Inprocess' 
    });

    const completedCount = await Project.countDocuments({
      _id: { $in: uniqueProjectIds },
      projectStatus: 'Completed'
    });

    res.status(200).json({
      assignedTasks,
      inprocessTasks,
      completedCount,
      inprocessCount: inProcessProjects.length,
      totalProjects: (completedCount+ inProcessProjects.length + assignedProgects.length),
      target: employeeData?.target || 0,
      success:true,
    });
  } catch (error) {
    res.status(500).json({ error: "Error In Employee dashboard controller: " + error.message });
  }
};

exports.create=async (req, res) => {
  try {
    const {name, mobileNo, hourlyRate, designation, email, password, department, confirmPassword, gender}=req.body;
    if(password !== confirmPassword){
      return res.status(400).json({
      error:`Password doesn\'t match!!!`,
      success: false
    });
    }

    const emp= await Employee.findOne({email});
    const company= await Company.findOne({email});
    const admin= await Admin.findOne({email});
    if(company || admin){
      return res.status(409).json({success: false, error:"Email already exists!!!"});
    }

    if(emp){
      console.log(emp);
      return res.status(409).json({success: false , error:"Employee with this email already exists!!!"});
    }

    const salt=await bcrypt.genSalt(10);
    const hashPassword=await bcrypt.hash(password,salt);
  
    const boyProfilePic = `https://avatar.iran.liara.run/public/boy?username=${email}`;
    const girlProfilePic = `https://avatar.iran.liara.run/public/girl?username=${email}`;
    const otherProfilePic= `https://avatar.iran.liara.run/username?username=${name}`;
    
    const newEmp = new Employee({
      name,
      mobileNo,
      hourlyRate,
      designation,
      company: req.user.company || req.user._id,
      department,
      email: email.toLowerCase().trim(),           
      password: hashPassword,
      gender,
      profilePic: gender === 'male' ? boyProfilePic : gender === 'female' ? girlProfilePic : otherProfilePic
    });

    if(newEmp){
      await newEmp.save();
      newUserMail(newEmp, password);
      res.status(201).json({
        message: `${newEmp.name} has been created successfully`,
        success: true
      });
    }
    else{
      res.status(400).json({
        success: false,
        error:"Invalid Employee Data!!!"
      });
    }


  } catch (error) {
    res.status(400).json({ error: "Error While Creating Employee: "+error.message });
  }

};

exports.deleteEmployee = async (req, res) => {
  try {
    const id = req.params.id;

    const hasServices = await Service.findOne({ allotTo: id });
    if (hasServices) {
      return res.status(400).json({success:false, error: `Cannot delete employee. There are services allocated to this employee.` });
    }

    const hasTaskSheets = await TaskSheet.findOne({ employees: id });
    if (hasTaskSheets) {
      return res.status(400).json({success:false, error: `Cannot delete employee. There are tasks assigned to this employee.` });
    }
    const employee = await Employee.findByIdAndDelete(id);
    if (!employee) {
      return res.status(404).json({success:false, error: `Employee not found` });
    }
    res.status(200).json({success:true, message: `${employee.name} has been deleted successfully` });
  } catch (error) {
    res.status(400).json({ error:"Error while Deleted Employee: "+error.message });
  }
};


exports.updateEmployee = async (req, res) => {
  try {
    const {id} = req.params;
    const originalData = await Employee.findById(id);
    const {name, department, mobileNo, hourlyRate, designation, email, target}= req.body

    
    if (!originalData) {
      return res.status(404).json({success:false, error: 'Employee not found' });
    }
    
    const updateData = {
      name,
      department,
      mobileNo,
      hourlyRate,
      designation,
      email, 
      target
    };

    const emp= await Employee.findOne({email: email.toLowerCase().trim()});
    if(emp && emp._id.toString() !== id) {
      return res.status(409).json({success: false, error:"Employee with this email already exists!!!"});
    } 

    let changes=[];
 
    const trackChanges = (fieldName, oldValue, newValue) => {
      if (typeof newValue === 'object' && newValue._id) {
        newValue = new ObjectId(newValue._id);
      }
      if (oldValue.toString() !== newValue.toString()) {
        changes.push({
          employeeId: id,
          fieldName: fieldName,
          oldValue: oldValue,
          newValue: newValue,
          changeReason: req.body.changeReason || 'Updated via Employee edit',
        });
      }
    };

    for (const key in updateData) {
      if (updateData[key] !== originalData[key]) {
        trackChanges(key, originalData[key], updateData[key]);
      }
    }

    if (changes.length > 0) {
      await EmployeeHistory.insertMany(changes);
    }
  
    await Employee.findByIdAndUpdate(id, { $set: updateData}, {runValidators: true});

    res.status(200).json({
     message: 'Employee data updated successfully',
     success: true
    });
  } catch (error) {
    console.log(error);
    res.status(400).json({ error: 'Error while updating Employee: ' + error.message });
  }
};


// ================= ✅ NEW: EMPLOYEE SKILLS =================

// PUT /api/employee/:id/skills   body: { skills: [{ name, rating (1-10), notes }], changeReason? }
// Replaces the employee's full skill list (send [] to clear all).
exports.updateSkills = async (req, res) => {
  try {
    const { id } = req.params;
    const user = req.user;
    const companyId = user.company || user._id;

    const employee = await Employee.findOne({ _id: id, company: companyId }).select('name skills').lean();
    if (!employee) {
      return res.status(404).json({ success: false, error: 'Employee not found' });
    }

    const { skills, error } = normalizeSkills(req.body.skills);
    if (error) {
      return res.status(400).json({ success: false, error });
    }

    // keep old updatedAt/updatedBy when a skill did not change
    const now = new Date();
    const previous = new Map((employee.skills || []).map((s) => [s.key, s]));
    const finalSkills = skills.map((s) => {
      const prev = previous.get(s.key);
      const unchanged = prev && prev.rating === s.rating && (prev.notes || '') === s.notes && prev.name === s.name;
      return {
        ...s,
        updatedAt: unchanged ? prev.updatedAt : now,
        updatedBy: unchanged ? prev.updatedBy : user._id,
      };
    });

    // updateOne validates only the skills path (old employee records with other
    // invalid fields will not block saving skills)
    await Employee.updateOne(
      { _id: id, company: companyId },
      { $set: { skills: finalSkills } },
      { runValidators: true }
    );

    const oldText = skillsToText(employee.skills || []);
    const newText = skillsToText(finalSkills);
    if (oldText !== newText) {
      await EmployeeHistory.create({
        employeeId: id,
        fieldName: 'skills',
        oldValue: oldText || 'None',
        newValue: newText || 'None',
        changeReason: req.body.changeReason || 'Skills updated by HR',
      });
    }

    res.status(200).json({
      success: true,
      message: `Skills of ${employee.name} saved successfully`,
      skills: finalSkills,
    });
  } catch (error) {
    console.error('Error updating employee skills:', error);
    res.status(400).json({ success: false, error: 'Error while saving skills: ' + error.message });
  }
};

// GET /api/employee/skills/list  -> all distinct skills used in the company
exports.getSkillList = async (req, res) => {
  try {
    const user = req.user;
    const skills = await getCompanySkills(user.company || user._id);
    res.status(200).json({ success: true, skills });
  } catch (error) {
    console.error('Error fetching skill list:', error);
    res.status(500).json({ success: false, error: 'Error while fetching skills: ' + error.message });
  }
};

// POST /api/employee/skills/match
// body: { skills: ["CCTV", "Networking"] }        -> rank by these skills
//   or  { text: "Gate camera not recording" }      -> detect skills from text, then rank
// optional: limit, minRating, departmentId, excludeIds
exports.matchEmployeesBySkills = async (req, res) => {
  try {
    const user = req.user;
    const companyId = user.company || user._id;
    const { skills, text, limit, minRating, departmentId, excludeIds } = req.body || {};
    const options = { limit, minRating, departmentId, excludeIds };

    let list = skills;
    if (typeof list === 'string') list = list.split(',');

    if (Array.isArray(list) && list.some((s) => String(s?.name || s || '').trim())) {
      const suggestions = await findBestEmployeesForSkills(companyId, list, options);
      return res.status(200).json({ success: true, detectedSkills: null, suggestions });
    }

    if (typeof text === 'string' && text.trim()) {
      const { detectedSkills, suggestions } = await suggestEmployeesForText(companyId, text.slice(0, 5000), options);
      return res.status(200).json({
        success: true,
        detectedSkills,
        suggestions,
        message: detectedSkills.length ? undefined : 'No known skill found in this text',
      });
    }

    return res.status(400).json({ success: false, error: 'Send skills or text to match' });
  } catch (error) {
    console.error('Error matching employees by skills:', error);
    res.status(500).json({ success: false, error: 'Error while matching employees: ' + error.message });
  }
};