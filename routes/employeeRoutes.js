const express = require('express');
const router = express.Router();
const employeeController = require('../controllers/employeeController');
const {permissionMiddleware, isLoggedIn} = require('../middlewares/auth');


router.get('/dashboard',isLoggedIn, employeeController.dashboard);

router.get('/',permissionMiddleware(['viewEmployee']),employeeController.showAll);

// ✅ FIXED: Changed from viewEmployee to isLoggedIn - so all logged-in users can access for dropdowns
router.get('/all', isLoggedIn, employeeController.getAllEmployees);

router.get('/dropdown', isLoggedIn, employeeController.getEmployeesForDropdown); // ✅ NEW: Lightweight dropdown endpoint

router.get('/search',permissionMiddleware(['viewEmployee']), employeeController.search);

// ========== Survey Engineers Endpoint ==========
// ✅ MOVED above '/:id' — before, GET /:id caught "/survey-engineers" first, so this never ran
router.get('/survey-engineers', isLoggedIn, async (req, res) => {
  try {
    const Employee = require('../models/employeeModel');
    const surveyEngineers = await Employee.find({
      role: { $in: ['Pre Sales Executive', 'pre sales executive', 'Pre_Sales_Executive'] },
      company: req.user.company || req.user._id
    }).select('name email department role');

    console.log('Found survey engineers:', surveyEngineers.length);

    res.status(200).json({
      success: true,
      employees: surveyEngineers,
      count: surveyEngineers.length
    });
  } catch (error) {
    console.error('Error fetching survey engineers:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// ========== ✅ NEW: Employee Skills ==========
// must stay ABOVE '/:id' routes
// all skills used in the company (autocomplete in Skills popup)
router.get('/skills/list', isLoggedIn, employeeController.getSkillList);

// rank employees for skills or for ticket / service / task text
// body: { skills: ["CCTV","Networking"] }  or  { text: "camera not working at gate" }
router.post('/skills/match', isLoggedIn, employeeController.matchEmployeesBySkills);

// HR sets the skills (1–10) of one employee
router.put('/:id/skills', permissionMiddleware(['updateEmployee']), employeeController.updateSkills);

router.post('/', permissionMiddleware(['createEmployee']),employeeController.create);

router.delete('/:id', permissionMiddleware(['deleteEmployee']), employeeController.deleteEmployee);

router.put('/:id', permissionMiddleware(['updateEmployee']), employeeController.updateEmployee);

router.get('/:id', permissionMiddleware(['viewEmployee']), employeeController.getEmployee);

module.exports = router;