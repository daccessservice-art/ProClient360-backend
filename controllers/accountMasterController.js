const AccountMaster = require('../models/accountMasterModel');
const Project = require('../models/projectModel');
const DeliveryChallan = require('../models/deliveryChallanModel');
const GRN = require('../models/grnModel');
const TaskSheet = require('../models/taskSheetModel');
const { bucket } = require('../utils/firebase');
const { logCreation, logUpdate } = require('../helpers/activityLogHelper');
const mongoose = require('mongoose');
const ExcelJS = require('exceljs');

// ─── Helper: Safely extract Company ID ─────────────────────────────
const getCompanyId = (user) => {
    if (user.company) {
        return typeof user.company === 'object' ? user.company._id : user.company;
    }
    return user._id;
};

// ─── Helper: Upload Multiple PDFs ──────────────────────────────────
const uploadMultiplePdfs = async (pdfsArray, folderName, invoiceNumber) => {
    const uploadedUrls = [];
    if (!pdfsArray || !Array.isArray(pdfsArray)) return uploadedUrls;

    for (let i = 0; i < pdfsArray.length; i++) {
        const pdfData = pdfsArray[i];
        if (pdfData && typeof pdfData === 'string' && pdfData.startsWith('data:')) {
            try {
                let base64String = pdfData.trim();
                if (base64String.includes(',')) {
                    base64String = base64String.split(',')[1];
                }
                if (!base64String || base64String.length < 100) continue;

                const buffer = Buffer.from(base64String, 'base64');
                if (buffer.length > 5 * 1024 * 1024) continue;

                const fileName = `${folderName}/${invoiceNumber || 'inv'}_${Date.now()}_${i}.pdf`;
                const file = bucket.file(fileName);
                await file.save(buffer, { metadata: { contentType: 'application/pdf' } });
                await file.makePublic();
                uploadedUrls.push(`https://storage.googleapis.com/${bucket.name}/${fileName}`);
            } catch (error) {
                console.error(`Error uploading PDF ${i}:`, error);
            }
        }
    }
    return uploadedUrls;
};

// ─── Helper: Compute invoice status ────────────────────────────────
// Single source of truth — used by both updateAccountActions & convertToInvoice
const computeInvoiceStatus = (totalInvoiceAmount, receivedAmount) => {
    if (totalInvoiceAmount <= 0) return 'Pending';
    const pending = totalInvoiceAmount - receivedAmount;
    if (pending <= 0)         return 'Paid';
    if (receivedAmount > 0)   return 'Partial';
    return 'Pending';
};

// ─── Helper: Compute effective total invoice amount ─────────────────
// If real invoices exist → use their sum.
// Otherwise fall back to PO value + tax (pre-invoice stage).
const computeTotalInvoiceAmount = (account, taxAmountOverride) => {
    const invoicedTotal = (account.invoiceHistory || []).reduce(
        (sum, inv) => sum + (inv.totalAmount || 0), 0
    );
    if (invoicedTotal > 0) return invoicedTotal;

    // No real invoices yet — use PO + tax
    const tax = taxAmountOverride !== undefined
        ? Number(taxAmountOverride)
        : (account.accountActions?.taxAmount || 0);
    return (account.basicAmount || 0) + tax;
};

// ─── Helper: populate project + the employee who CREATED the project ──
// Project.createdBy → Employee, so we can show "Created By" in Accounts.
const PROJECT_POPULATE = {
    path: 'projectId',
    select: 'name projectStatus completeLevel createdBy createdAt',
    populate: { path: 'createdBy', model: 'Employee', select: 'name' }
};

// ─── Helper: build the account list query ───────────────────────────
// Shared by getAllAccounts (grid) and exportFollowUpAccounts (Excel),
// so the Excel file always matches what the grid shows.
const buildAccountQuery = (companyId, { invoiceStatus, search, followUpDue, excludePaid } = {}) => {
    const query = { company: companyId };

    if (invoiceStatus && ['Pending', 'Partial', 'Paid', 'Overdue'].includes(invoiceStatus)) {
        query['accountActions.invoiceStatus'] = invoiceStatus;
    } else if (excludePaid === 'true' || excludePaid === true) {
        // ✅ Follow-Up page: filter Paid on the SERVER so every page has
        // exactly `limit` rows and totalPages / totalRecords are correct.
        query['accountActions.invoiceStatus'] = { $ne: 'Paid' };
    }

    if (followUpDue === 'today') {
        const today    = new Date(); today.setHours(0, 0, 0, 0);
        const tomorrow = new Date(today); tomorrow.setDate(tomorrow.getDate() + 1);
        query['accountActions.nextFollowUpDate'] = { $gte: today, $lt: tomorrow };
    } else if (followUpDue === 'overdue') {
        const today = new Date(); today.setHours(0, 0, 0, 0);
        query['accountActions.nextFollowUpDate'] = { $lt: today };
        query['accountActions.invoiceStatus']    = { $ne: 'Paid' };
    }

    if (search && String(search).trim() !== '') {
        const s = String(search).trim();
        query.$or = [
            { customerName: { $regex: s, $options: 'i' } },
            { projectName:  { $regex: s, $options: 'i' } },
            { poNumber:     { $regex: s, $options: 'i' } }
        ];
    }

    return query;
};

// ───────────────────────────────────────────────────────────────────
// GET ALL ACCOUNTS
// ───────────────────────────────────────────────────────────────────
exports.getAllAccounts = async (req, res) => {
    try {
        const user = req.user;
        const page  = Math.max(1, parseInt(req.query.page)  || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
        const skip  = (page - 1) * limit;

        const companyId = new mongoose.Types.ObjectId(getCompanyId(user));
        const query = buildAccountQuery(companyId, req.query);

        const [accounts, totalRecords] = await Promise.all([
            AccountMaster.find(query)
                // sort BEFORE skip/limit; _id tie-breaker keeps pages stable
                // (no rows repeated / skipped between pages)
                .sort({ updatedAt: -1, createdAt: -1, _id: -1 })
                .skip(skip)
                .limit(limit)
                .populate(PROJECT_POPULATE)
                .lean(),
            AccountMaster.countDocuments(query)
        ]);

        // flat field for the UI: name of the employee who created the project
        accounts.forEach(a => {
            a.projectCreatedBy = a.projectId?.createdBy?.name || 'N/A';
        });

        const totalPages = Math.ceil(totalRecords / limit);

        res.status(200).json({
            success: true,
            accounts,
            pagination: {
                currentPage: page,
                totalPages,
                totalRecords,
                limit,
                hasNextPage: page < totalPages,
                hasPrevPage: page > 1
            }
        });
    } catch (error) {
        console.error('Error in getAllAccounts:', error);
        res.status(500).json({ error: 'Error fetching accounts: ' + error.message });
    }
};

// ───────────────────────────────────────────────────────────────────
// GET ACCOUNT BY PROJECT ID
// ───────────────────────────────────────────────────────────────────
exports.getAccountByProject = async (req, res) => {
    try {
        const { projectId } = req.params;
        const user = req.user;
        const companyId = new mongoose.Types.ObjectId(getCompanyId(user));

        let account = await AccountMaster.findOne({ projectId, company: companyId })
            .populate(PROJECT_POPULATE)
            .lean();

        if (!account) {
            const created = await exports.createAccountFromProject(projectId, user);
            if (!created) {
                return res.status(404).json({ success: false, error: 'Account not found' });
            }
            account = await AccountMaster.findById(created._id)
                .populate(PROJECT_POPULATE)
                .lean();
        }

        account.projectCreatedBy = account.projectId?.createdBy?.name || 'N/A';

        res.status(200).json({ success: true, account });
    } catch (error) {
        console.error('Error in getAccountByProject:', error);
        res.status(500).json({ error: 'Error fetching account: ' + error.message });
    }
};

// ───────────────────────────────────────────────────────────────────
// AUTO-CREATE ACCOUNT FROM PROJECT
// ───────────────────────────────────────────────────────────────────
exports.createAccountFromProject = async (projectId, user) => {
    try {
        const project = await Project.findById(projectId)
            .populate('custId', 'custName')
            .lean();

        if (!project) return null;

        const existing = await AccountMaster.findOne({ projectId });
        if (existing) return existing;

        const companyId = getCompanyId(user);

        const account = await AccountMaster.create({
            projectId:   project._id,
            company:     companyId,
            customerName: project.custId?.custName || 'N/A',
            projectName:  project.name,
            poNumber:     project.purchaseOrderNo,
            product:      project.category,
            paymentTerms: {
                advancePay:          project.advancePay          || 0,
                payAgainstDelivery:  project.payAgainstDelivery  || 0,
                payAfterCompletion:  project.payAfterCompletion  || 0,
                retention:           project.retention           || 0
            },
            basicAmount: project.purchaseOrderValue,
            deliveryStatus: {
                materialDeliveredPercentage: 0,
                pendingMaterial: 'N/A',
                deliveryCompletedDate: null
            },
            installationStatus: {
                workCompletedPercentage: project.completeLevel || 0,
                pendingWork:        project.completeLevel >= 100 ? 'None' : 'In Progress',
                installationStatus: project.completeLevel >= 100 ? 'Completed'
                    : project.completeLevel > 0 ? 'In Progress' : 'Not Started'
            },
            createdBy: user._id
        });

        await logCreation(account, user, { params: { projectId } }, 'AccountMaster');
        return account;
    } catch (error) {
        console.error('Error in createAccountFromProject:', error);
        return null;
    }
};

// ───────────────────────────────────────────────────────────────────
// UPDATE ACCOUNT ACTIONS  ← main fix is here
// ───────────────────────────────────────────────────────────────────
exports.updateAccountActions = async (req, res) => {
    try {
        const { id }   = req.params;
        const user     = req.user;
        const body     = req.body;

        const account = await AccountMaster.findById(id);
        if (!account) {
            return res.status(404).json({ success: false, error: 'Account not found' });
        }

        const oldData = { ...account.accountActions.toObject() };

        // Build the update payload — start with a clean copy
        const updatePayload = { ...account.accountActions.toObject() };

        // ── Apply incoming scalar fields ──
        const scalarFields = [
            'advancePaymentReceived',
            'receivedAmount',
            'taxAmount',
            'customerPaymentRemark',
            'nextFollowUpDate',
        ];
        scalarFields.forEach(field => {
            if (body[field] !== undefined) {
                updatePayload[field] = body[field];
            }
        });

        // ── Re-compute totals whenever money fields touched ──
        const moneyTouched = ['taxAmount', 'receivedAmount'].some(f => body[f] !== undefined);
        if (moneyTouched) {
            const taxAmount      = Number(updatePayload.taxAmount)      || 0;
            const receivedAmount = Number(updatePayload.receivedAmount) || 0;

            // KEY FIX: if real invoices exist, their sum is the authoritative total.
            // Only fall back to PO+tax when no invoices have been raised yet.
            const totalInvoiceAmount = computeTotalInvoiceAmount(account, taxAmount);
            const pendingAmount      = Math.max(0, totalInvoiceAmount - receivedAmount);

            updatePayload.totalInvoiceAmount = totalInvoiceAmount;
            updatePayload.pendingAmount      = pendingAmount;
            updatePayload.invoiceStatus      = computeInvoiceStatus(totalInvoiceAmount, receivedAmount);
        }

        // ── Never overwrite invoicePdfs through this endpoint ──
        // (PDF uploads go through convertToInvoice only)
        delete updatePayload.invoicePdfs;

        const updatedAccount = await AccountMaster.findByIdAndUpdate(
            id,
            { $set: { accountActions: updatePayload } },
            { new: true, runValidators: true }
        );

        await logUpdate(
            { accountActions: oldData },
            { accountActions: updatedAccount.accountActions },
            user, req, 'AccountMaster'
        );

        res.status(200).json({
            success: true,
            message: 'Account updated successfully',
            account: updatedAccount
        });
    } catch (error) {
        console.error('Error in updateAccountActions:', error);
        res.status(500).json({ error: 'Error updating account: ' + error.message });
    }
};

// ───────────────────────────────────────────────────────────────────
// CONVERT TO INVOICE (Multiple PDFs)
// ───────────────────────────────────────────────────────────────────
exports.convertToInvoice = async (req, res) => {
    try {
        const { id } = req.params;
        const user   = req.user;
        const { invoiceNumber, invoiceDate, taxAmount, invoicePdfs, invoiceAmount } = req.body;

        const account = await AccountMaster.findById(id);
        if (!account) {
            return res.status(404).json({ success: false, error: 'Account not found' });
        }

        if (!invoiceNumber || !invoiceNumber.trim()) {
            return res.status(400).json({ success: false, error: 'Invoice number is required' });
        }

        // Duplicate invoice-number guard
        const duplicate = account.invoiceHistory.find(
            inv => inv.invoiceNumber === invoiceNumber.trim()
        );
        if (duplicate) {
            return res.status(400).json({
                success: false,
                error: 'Invoice number already exists for this project'
            });
        }

        const invAmount  = Number(invoiceAmount) || account.basicAmount;
        const invTax     = Number(taxAmount)     || 0;
        const totalAmount = invAmount + invTax;

        // Totals including new invoice
        const previousInvoicedTotal = (account.invoiceHistory || []).reduce(
            (sum, inv) => sum + (inv.totalAmount || 0), 0
        );
        const totalInvoiceAmount = previousInvoicedTotal + totalAmount;
        const receivedAmount     = account.accountActions.receivedAmount || 0;
        const pendingAmount      = Math.max(0, totalInvoiceAmount - receivedAmount);
        const invoiceStatus      = computeInvoiceStatus(totalInvoiceAmount, receivedAmount);

        // Upload PDFs
        const invoicePdfUrls = await uploadMultiplePdfs(invoicePdfs, 'Invoices', invoiceNumber);

        const invoiceEntry = {
            invoiceNumber: invoiceNumber.trim(),
            invoiceDate:   invoiceDate ? new Date(invoiceDate) : new Date(),
            invoiceAmount: invAmount,
            taxAmount:     invTax,
            totalAmount,
            invoicePdfs:   invoicePdfUrls,
            status:        invoiceStatus,
            createdAt:     new Date()
        };

        const updatedAccount = await AccountMaster.findByIdAndUpdate(
            id,
            {
                $set: {
                    'accountActions.invoiceNumber':      invoiceNumber.trim(),
                    'accountActions.invoiceDate':        invoiceDate ? new Date(invoiceDate) : new Date(),
                    'accountActions.taxAmount':          invTax,
                    'accountActions.totalInvoiceAmount': totalInvoiceAmount,
                    'accountActions.pendingAmount':      pendingAmount,
                    'accountActions.invoiceStatus':      invoiceStatus,
                    ...(invoicePdfUrls.length > 0 && {
                        'accountActions.invoicePdfs': invoicePdfUrls
                    })
                },
                $push: { invoiceHistory: invoiceEntry }
            },
            { new: true }
        );

        await logUpdate(
            { accountActions: account.accountActions },
            { accountActions: updatedAccount.accountActions },
            user, req, 'AccountMaster'
        );

        res.status(200).json({
            success: true,
            message: `Invoice #${invoiceNumber} created with ${invoicePdfUrls.length} PDF(s). Total invoices: ${updatedAccount.invoiceHistory.length}`,
            account: updatedAccount
        });
    } catch (error) {
        console.error('Error in convertToInvoice:', error);
        res.status(500).json({ error: 'Error creating invoice: ' + error.message });
    }
};

// ───────────────────────────────────────────────────────────────────
// ADD FOLLOW-UP
// ───────────────────────────────────────────────────────────────────
exports.addFollowUp = async (req, res) => {
    try {
        const { id } = req.params;
        const { followUpDate, nextFollowUpDate, remark, contactPerson, contacts } = req.body;

        const account = await AccountMaster.findById(id);
        if (!account) {
            return res.status(404).json({ success: false, error: 'Account not found' });
        }

        if (!nextFollowUpDate) {
            return res.status(400).json({ success: false, error: 'Next follow-up date is required' });
        }
        if (!remark || !String(remark).trim()) {
            return res.status(400).json({ success: false, error: 'Remark is required' });
        }

        // Contacts are OPTIONAL — keep only rows that have at least one value
        let sanitizedContacts = [];
        if (contacts && Array.isArray(contacts)) {
            sanitizedContacts = contacts
                .map(c => ({
                    contactPerson: (c.contactPerson || '').trim(),
                    contactEmail:  (c.contactEmail  || '').trim(),
                    contactPhone:  (c.contactPhone  || '').trim()
                }))
                .filter(c => c.contactPerson || c.contactEmail || c.contactPhone);
        }

        const followUpEntry = {
            followUpDate:     followUpDate ? new Date(followUpDate) : new Date(),
            nextFollowUpDate: new Date(nextFollowUpDate),
            remark,
            contactPerson: sanitizedContacts.length > 0
                ? sanitizedContacts[0].contactPerson
                : (contactPerson || ''),
            contacts:  sanitizedContacts,
            createdAt: new Date()
        };

        const updatedAccount = await AccountMaster.findByIdAndUpdate(
            id,
            {
                $push: { followUpHistory: followUpEntry },
                $set:  {
                    'accountActions.nextFollowUpDate': new Date(nextFollowUpDate),
                    'accountActions.lastFollowUpDate': followUpEntry.followUpDate
                }
            },
            { new: true }
        );

        res.status(200).json({
            success: true,
            message: 'Follow-up added successfully',
            account: updatedAccount
        });
    } catch (error) {
        console.error('Error in addFollowUp:', error);
        res.status(500).json({ error: 'Error adding follow-up: ' + error.message });
    }
};

// ───────────────────────────────────────────────────────────────────
// GET FOLLOW-UP ALERTS
// ───────────────────────────────────────────────────────────────────
exports.getFollowUpAlerts = async (req, res) => {
    try {
        const user      = req.user;
        const companyId = new mongoose.Types.ObjectId(getCompanyId(user));

        const today    = new Date(); today.setHours(0, 0, 0, 0);
        const tomorrow = new Date(today); tomorrow.setDate(tomorrow.getDate() + 1);

        const alerts = await AccountMaster.find({
            company: companyId,
            'accountActions.nextFollowUpDate': { $lt: tomorrow },
            'accountActions.invoiceStatus':    { $ne: 'Paid' }
        })
            .populate('projectId', 'name')
            .sort({ 'accountActions.nextFollowUpDate': 1 })
            .lean();

        const todayAlerts   = alerts.filter(a => {
            const d = new Date(a.accountActions.nextFollowUpDate);
            return d >= today && d < tomorrow;
        });
        const overdueAlerts = alerts.filter(a => {
            const d = new Date(a.accountActions.nextFollowUpDate);
            return d < today;
        });

        res.status(200).json({
            success: true,
            todayAlerts,
            overdueAlerts,
            totalAlerts: alerts.length
        });
    } catch (error) {
        console.error('Error in getFollowUpAlerts:', error);
        res.status(500).json({ error: 'Error fetching follow-up alerts: ' + error.message });
    }
};

// ───────────────────────────────────────────────────────────────────
// SYNC ACCOUNT WITH PROJECT
// ───────────────────────────────────────────────────────────────────
exports.syncWithProject = async (req, res) => {
    try {
        const { projectId } = req.params;

        const account = await AccountMaster.findOne({ projectId });
        if (!account) {
            return res.status(404).json({ success: false, error: 'Account not found' });
        }

        const project = await Project.findById(projectId)
            .populate('custId', 'custName')
            .lean();

        if (!project) {
            return res.status(404).json({ success: false, error: 'Project not found' });
        }

        const updateData = {
            customerName: project.custId?.custName || account.customerName,
            projectName:  project.name,
            poNumber:     project.purchaseOrderNo,
            product:      project.category,
            paymentTerms: {
                advancePay:         project.advancePay         || 0,
                payAgainstDelivery: project.payAgainstDelivery || 0,
                payAfterCompletion: project.payAfterCompletion || 0,
                retention:          project.retention          || 0
            },
            basicAmount: project.purchaseOrderValue,
            installationStatus: {
                ...account.installationStatus,
                workCompletedPercentage: project.completeLevel || 0,
                installationStatus: project.completeLevel >= 100 ? 'Completed'
                    : project.completeLevel > 0 ? 'In Progress' : 'Not Started'
            }
        };

        const updatedAccount = await AccountMaster.findByIdAndUpdate(
            account._id,
            { $set: updateData },
            { new: true }
        );

        res.status(200).json({
            success: true,
            message: 'Account synced with project successfully',
            account: updatedAccount
        });
    } catch (error) {
        console.error('Error in syncWithProject:', error);
        res.status(500).json({ error: 'Error syncing account: ' + error.message });
    }
};

// ───────────────────────────────────────────────────────────────────
// GET ACCOUNT STATISTICS
// ───────────────────────────────────────────────────────────────────
exports.getAccountStats = async (req, res) => {
    try {
        const user      = req.user;
        const companyId = new mongoose.Types.ObjectId(getCompanyId(user));

        const stats = await AccountMaster.aggregate([
            { $match: { company: companyId } },
            {
                $group: {
                    _id: null,
                    totalAccounts:       { $sum: 1 },
                    totalBasicAmount:    { $sum: '$basicAmount' },
                    totalReceivedAmount: { $sum: '$accountActions.receivedAmount' },
                    totalPendingAmount:  { $sum: '$accountActions.pendingAmount' },
                    totalTaxAmount:      { $sum: '$accountActions.taxAmount' },
                    paidCount:    { $sum: { $cond: [{ $eq: ['$accountActions.invoiceStatus', 'Paid'] },    1, 0] } },
                    pendingCount: { $sum: { $cond: [{ $eq: ['$accountActions.invoiceStatus', 'Pending'] }, 1, 0] } },
                    partialCount: { $sum: { $cond: [{ $eq: ['$accountActions.invoiceStatus', 'Partial'] }, 1, 0] } },
                    overdueCount: { $sum: { $cond: [{ $eq: ['$accountActions.invoiceStatus', 'Overdue'] }, 1, 0] } }
                }
            }
        ]);

        res.status(200).json({
            success: true,
            stats: stats[0] || {
                totalAccounts: 0, totalBasicAmount: 0, totalReceivedAmount: 0,
                totalPendingAmount: 0, totalTaxAmount: 0,
                paidCount: 0, pendingCount: 0, partialCount: 0, overdueCount: 0
            }
        });
    } catch (error) {
        console.error('Error in getAccountStats:', error);
        res.status(500).json({ error: 'Error fetching account stats: ' + error.message });
    }
};

// ───────────────────────────────────────────────────────────────────
// BULK SYNC ALL PROJECTS
// ───────────────────────────────────────────────────────────────────
exports.bulkSyncAllProjects = async (req, res) => {
    try {
        const user      = req.user;
        const companyId = getCompanyId(user);

        const projects = await Project.find({ company: companyId })
            .populate('custId', 'custName')
            .lean();

        let created = 0, skipped = 0;
        const errors = [];

        for (const project of projects) {
            try {
                const exists = await AccountMaster.findOne({ projectId: project._id });
                if (exists) { skipped++; continue; }

                if (!project.purchaseOrderValue || project.purchaseOrderValue <= 0) {
                    skipped++; continue;
                }

                await AccountMaster.create({
                    projectId:    project._id,
                    company:      companyId,
                    customerName: project.custId?.custName || 'N/A',
                    projectName:  project.name             || 'N/A',
                    poNumber:     project.purchaseOrderNo  || 'N/A',
                    product:      project.category         || 'N/A',
                    paymentTerms: {
                        advancePay:         project.advancePay         || 0,
                        payAgainstDelivery: project.payAgainstDelivery || 0,
                        payAfterCompletion: project.payAfterCompletion || 0,
                        retention:          project.retention          || 0
                    },
                    basicAmount: project.purchaseOrderValue,
                    deliveryStatus: {
                        materialDeliveredPercentage: 0,
                        pendingMaterial: 'N/A'
                    },
                    installationStatus: {
                        workCompletedPercentage: project.completeLevel || 0,
                        pendingWork:        project.completeLevel >= 100 ? 'None' : 'Pending',
                        installationStatus: project.completeLevel >= 100 ? 'Completed'
                            : project.completeLevel > 0 ? 'In Progress' : 'Not Started'
                    },
                    createdBy: user._id
                });
                created++;
            } catch (err) {
                errors.push({ project: project.name, error: err.message });
                skipped++;
            }
        }

        res.status(200).json({
            success: true,
            message: `Sync complete. Created: ${created}, Skipped: ${skipped}`,
            created,
            skipped,
            errors
        });
    } catch (error) {
        console.error('Error in bulkSyncAllProjects:', error);
        res.status(500).json({ error: 'Bulk sync failed: ' + error.message });
    }
};
// ───────────────────────────────────────────────────────────────────
// EXPORT FOLLOW-UP ACCOUNTS → EXCEL (download only)
// GET /api/account/export/follow-up?followUpDue=&search=
// Same filters as the Follow-Up grid (Paid excluded), but ALL rows, no paging.
// ───────────────────────────────────────────────────────────────────
const IST_TZ = 'Asia/Kolkata';
const IST_OFFSET_MS = 330 * 60 * 1000; // +05:30

// 'YYYY-MM-DD' of a date as seen in India (server may run in UTC)
const istDayKey = (d) => {
    if (!d) return null;
    const dt = new Date(d);
    if (isNaN(dt)) return null;
    return dt.toLocaleDateString('en-CA', { timeZone: IST_TZ });
};

// ExcelJS writes Dates as UTC — shift so Excel shows the IST date/time
const toExcelDate = (d) => {
    if (!d) return null;
    const dt = new Date(d);
    return isNaN(dt) ? null : new Date(dt.getTime() + IST_OFFSET_MS);
};

const sumInvoices = (acc) =>
    (acc.invoiceHistory || []).reduce((s, inv) => s + (inv.totalAmount || 0), 0);

// Mirrors the badges on the Follow-Up grid
const getFollowUpStatus = (acc, todayKey) => {
    const next = acc.accountActions?.nextFollowUpDate;
    if (!next) return 'Not Set';
    const doneToday = (acc.followUpHistory || []).some(
        e => istDayKey(e.followUpDate || e.createdAt) === todayKey
    );
    if (doneToday) return 'Done Today';
    const nextKey = istDayKey(next);
    if (nextKey === todayKey) return 'Due Today';
    if (nextKey < todayKey)   return 'Overdue';
    return 'Upcoming';
};

// Mirrors needsInvoiceFollowUp() on the grid
const hasNewInvoice = (acc) => {
    const invoices = acc.invoiceHistory || [];
    if (invoices.length === 0) return false;
    const latest  = invoices[invoices.length - 1];
    const invDate = new Date(latest.createdAt || latest.invoiceDate);
    const last    = acc.accountActions?.lastFollowUpDate;
    if (!last) return true;
    return invDate > new Date(last);
};

const formatContacts = (entry) => {
    let list = (entry.contacts || []).filter(c => c.contactPerson || c.contactEmail || c.contactPhone);
    if (list.length === 0 && entry.contactPerson) list = [{ contactPerson: entry.contactPerson }];
    return list
        .map(c => [c.contactPerson, c.contactPhone, c.contactEmail].filter(Boolean).join(' / '))
        .join('\n');
};

const HEADER_FILL   = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF212529' } };
const HEADER_FONT   = { bold: true, color: { argb: 'FFFFFFFF' } };
const DUE_FILL      = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF3CD' } }; // yellow
const OVERDUE_FILL  = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8D7DA' } }; // red
const NEWINV_FILL   = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFCFF4FC' } }; // blue
const TOTAL_FILL    = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE9ECEF' } };
const INR_FMT       = '"₹"#,##,##0.00';
const DATE_FMT      = 'dd-mmm-yyyy';

const styleHeader = (sheet) => {
    const header = sheet.getRow(1);
    header.font = HEADER_FONT;
    header.fill = HEADER_FILL;
    header.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    header.height = 22;
    sheet.views = [{ state: 'frozen', ySplit: 1 }];
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: sheet.columnCount } };
};

const buildFollowUpWorkbook = (accounts, todayKey) => {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'ProClient360';
    wb.created = new Date();

    // ── Sheet 1: one row per account ──
    const ws = wb.addWorksheet('Follow-Up Accounts');
    ws.columns = [
        { header: 'Sr. No',              key: 'sr',            width: 7  },
        { header: 'Customer Name',       key: 'customer',      width: 34 },
        { header: 'Project Name',        key: 'project',       width: 34 },
        { header: 'PO Number',           key: 'po',            width: 26 },
        { header: 'Created By',          key: 'createdBy',     width: 20 },
        { header: 'PO Value',            key: 'poValue',       width: 16, style: { numFmt: INR_FMT } },
        { header: 'Invoiced',            key: 'invoiced',      width: 16, style: { numFmt: INR_FMT } },
        { header: 'Received',            key: 'received',      width: 16, style: { numFmt: INR_FMT } },
        { header: 'Outstanding',         key: 'outstanding',   width: 16, style: { numFmt: INR_FMT } },
        { header: 'Invoice Status',      key: 'invStatus',     width: 14 },
        { header: 'No. of Invoices',     key: 'invCount',      width: 10 },
        { header: 'New Invoice Pending', key: 'newInvoice',    width: 12 },
        { header: 'Last Follow-Up',      key: 'lastFU',        width: 14, style: { numFmt: DATE_FMT } },
        { header: 'Next Follow-Up',      key: 'nextFU',        width: 14, style: { numFmt: DATE_FMT } },
        { header: 'Follow-Up Status',    key: 'fuStatus',      width: 14 },
        { header: 'No. of Follow-Ups',   key: 'fuCount',       width: 10 },
        { header: 'Last Contact(s)',     key: 'lastContacts',  width: 32 },
        { header: 'Last Remark',         key: 'lastRemark',    width: 50 },
        { header: 'Payment Remark',      key: 'payRemark',     width: 40 },
    ];
    styleHeader(ws);

    let totPO = 0, totInv = 0, totRec = 0, totOut = 0;

    accounts.forEach((acc, i) => {
        const aa       = acc.accountActions || {};
        const history  = acc.followUpHistory || [];
        const lastEntry = history.length ? history[history.length - 1] : null;
        const invoiced = sumInvoices(acc);
        const fuStatus = getFollowUpStatus(acc, todayKey);
        const newInv   = hasNewInvoice(acc);

        totPO  += acc.basicAmount || 0;
        totInv += invoiced;
        totRec += aa.receivedAmount || 0;
        totOut += aa.pendingAmount || 0;

        const row = ws.addRow({
            sr:           i + 1,
            customer:     acc.customerName || 'N/A',
            project:      acc.projectName  || 'N/A',
            po:           acc.poNumber     || 'N/A',
            createdBy:    acc.projectId?.createdBy?.name || 'N/A',
            poValue:      acc.basicAmount || 0,
            invoiced,
            received:     aa.receivedAmount || 0,
            outstanding:  aa.pendingAmount  || 0,
            invStatus:    aa.invoiceStatus  || 'N/A',
            invCount:     (acc.invoiceHistory || []).length,
            newInvoice:   newInv ? 'Yes' : 'No',
            lastFU:       toExcelDate(aa.lastFollowUpDate),
            nextFU:       toExcelDate(aa.nextFollowUpDate),
            fuStatus,
            fuCount:      history.length,
            lastContacts: lastEntry ? formatContacts(lastEntry) : '',
            lastRemark:   lastEntry?.remark || '',
            payRemark:    aa.customerPaymentRemark || '',
        });
        row.alignment = { vertical: 'top', wrapText: true };

        // same colour logic as the grid rows
        if (fuStatus === 'Due Today')    row.fill = DUE_FILL;
        else if (fuStatus === 'Overdue') row.fill = OVERDUE_FILL;
        else if (newInv)                 row.fill = NEWINV_FILL;
    });

    // totals row
    if (accounts.length > 0) {
        const total = ws.addRow({
            customer: `TOTAL (${accounts.length} accounts)`,
            poValue: totPO, invoiced: totInv, received: totRec, outstanding: totOut,
        });
        total.font = { bold: true };
        total.fill = TOTAL_FILL;
    }

    // ── Sheet 2: full follow-up history (one row per follow-up) ──
    const hs = wb.addWorksheet('Follow-Up History');
    hs.columns = [
        { header: 'Customer Name',  key: 'customer', width: 34 },
        { header: 'Project Name',   key: 'project',  width: 34 },
        { header: 'PO Number',      key: 'po',       width: 26 },
        { header: 'Follow-Up Date', key: 'date',     width: 14, style: { numFmt: DATE_FMT } },
        { header: 'Next Follow-Up', key: 'next',     width: 14, style: { numFmt: DATE_FMT } },
        { header: 'Contacts',       key: 'contacts', width: 36 },
        { header: 'Remark',         key: 'remark',   width: 70 },
    ];
    styleHeader(hs);

    accounts.forEach(acc => {
        [...(acc.followUpHistory || [])].reverse().forEach(f => {
            const r = hs.addRow({
                customer: acc.customerName || 'N/A',
                project:  acc.projectName  || 'N/A',
                po:       acc.poNumber     || 'N/A',
                date:     toExcelDate(f.followUpDate || f.createdAt),
                next:     toExcelDate(f.nextFollowUpDate),
                contacts: formatContacts(f),
                remark:   f.remark || '',
            });
            r.alignment = { vertical: 'top', wrapText: true };
        });
    });

    return wb;
};

exports.exportFollowUpAccounts = async (req, res) => {
    try {
        const companyId = new mongoose.Types.ObjectId(getCompanyId(req.user));
        const { followUpDue, search } = req.query;

        // Follow-Up page always hides Paid accounts
        const query = buildAccountQuery(companyId, { followUpDue, search, excludePaid: true });

        const accounts = await AccountMaster.find(query)
            .select('-accountActions.invoicePdfs -invoiceHistory.invoicePdfs')
            .sort({ updatedAt: -1, createdAt: -1, _id: -1 }) // same order as the grid
            .populate(PROJECT_POPULATE)
            .lean();

        const todayKey = istDayKey(new Date());
        const wb = buildFollowUpWorkbook(accounts, todayKey);

        const suffix   = followUpDue === 'today' ? '_DueToday' : followUpDue === 'overdue' ? '_Overdue' : '';
        const fileName = `Account_FollowUp${suffix}_${todayKey}.xlsx`;

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
        await wb.xlsx.write(res);
        res.end();
    } catch (error) {
        console.error('Error in exportFollowUpAccounts:', error);
        if (!res.headersSent) {
            res.status(500).json({ success: false, error: 'Error exporting follow-ups: ' + error.message });
        } else {
            res.end();
        }
    }
};

// exported for testing
exports._buildFollowUpWorkbook = buildFollowUpWorkbook;