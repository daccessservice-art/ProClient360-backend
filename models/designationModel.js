const mongoose = require('mongoose');

const designationSchema = new mongoose.Schema({
    name: {
        type: String,
        required: [true, 'Designation name is required'],
        maxlength: [50, 'Designation name cannot exceed 50 characters'],
        trim: true,
        validate: {
            // Allows letters, numbers & special characters — but NOT only numbers
            validator: function (value) {
                return !/^[0-9\s]+$/.test(value);
            },
            message: 'Designation name cannot contain only numbers',
        },
    },
    company: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Company'
    },
    department: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Department'
    },
    permissions: [{
        type: String,
        required: [true, 'Permissions are required'],
        enum: [
            'createCustomer',
            'updateCustomer',
            'deleteCustomer',
            'viewCustomer',

            'viewTask',
            'createTask',
            'updateTask',
            'deleteTask',

            'viewSubTask',
            'viewMySubTask',
            'createSubTask',
            'updateSubTask',
            'updateMySubTask',
            'deleteSubTask',

            'createProject',
            'updateProject',
            'deleteProject',
            'viewProject',

            'createEmployee',
            'updateEmployee',
            'deleteEmployee',
            'viewEmployee',

            'viewTaskSheet',
            'createTaskSheet',
            'updateTaskSheet',
            'deleteTaskSheet',

            'viewDesignation',
            'createDesignation',
            'updateDesignation',
            'deleteDesignation',

            'viewDepartment',
            'createDepartment',
            'updateDepartment',
            'deleteDepartment',

            'viewService',
            'createService',
            'updateService',
            'deleteService',

            // NEW - My Service (Service Employee: only own assigned services)
            'viewMyService',
            'updateMyService',

            // ✅ NEW — Ticket Master (separate from Service)
            'createTicket',
            'viewTicket',
            'updateTicket',
            'deleteTicket',

            "viewFeedback",
            "createFeedback",
            "updateFeedback",
            "deleteFeedback",

            "viewMarketingDashboard",
            "assignLead",
            "updateMarketing",
            "deleteMarketing",

            "viewLead",
            "createLead",
            "updateLead",
            "deleteLead",

            "viewAnnualReport",
            "createAnnualReport",
            "updateAnnualReport",
            "deleteAnnualReport",

            "viewActivityLog",
            "createActivityLog",
            "updateActivityLog",
            "deleteActivityLog",

            "viewAMC",
            "createAMC",
            "updateAMC",
            "deleteAMC",

            "viewOldAMCHistory",
            "createOldAMCHistory",
            "updateOldAMCHistory",
            "deleteOldAMCHistory",

            "viewInventory",
            "createInventory",
            "updateInventory",
            "deleteInventory",

            'createVendor',
            'updateVendor',
            'deleteVendor',
            'viewVendor',

            "viewProduct",
            "createProduct",
            "updateProduct",
            "deleteProduct",

            'createPurchaseOrder',
            'viewPurchaseOrder',
            'updatePurchaseOrder',
            'deletePurchaseOrder',

            'createGRN',
            'viewGRN',
            'updateGRN',
            'deleteGRN',

            'createQC',
            'viewQC',
            'updateQC',
            'deleteQC',

            'createDC',
            'viewDC',
            'updateDC',
            'deleteDC',

            'createMRF',
            'viewMRF',
            'updateMRF',
            'deleteMRF',

            'viewSalesManagerMaster',
            'createSalesManagerMaster',
            'updateSalesManagerMaster',
            'deleteSalesManagerMaster',

            'createExhibition',
            'viewExhibition',
            'updateExhibition',
            'deleteExhibition',

            'createExhibitionVisit',
            'viewExhibitionVisit',
            'updateExhibitionVisit',
            'deleteExhibitionVisit',

            'viewAccountMaster',
            'createAccountMaster',
            'updateAccountMaster',
            'deleteAccountMaster',

            'surveyEngineer',
            'viewSurveyDashboard',

            'createSurveyEngineer',
            'viewSurveyEngineer',
            'updateSurveyEngineer',
            'deleteSurveyEngineer',
            'createSurveyReport',
            'viewSurveyReport',
            'updateSurveyReport',
            'deleteSurveyReport',

            'createProjectPurchase',
            'viewProjectPurchase',
            'updateProjectPurchase',
            'deleteProjectPurchase',

            'createCampaign',
            'viewCampaign',
            'updateCampaign',
            'deleteCampaign',
            'sendCampaign',

            // ✅ NEW — Entero Systems WhatsApp Campaign
            'createEnteroCampaign',
            'viewEnteroCampaign',
            'updateEnteroCampaign',
            'deleteEnteroCampaign',
            'sendEnteroCampaign',
        ],
    }]

}, {
    timestamps: true,
});

// Same designation name allowed in different departments / companies, not twice in the same one
designationSchema.index({ name: 1, department: 1, company: 1 }, { unique: true });

const Designation = mongoose.model('Designation', designationSchema);

module.exports = Designation;