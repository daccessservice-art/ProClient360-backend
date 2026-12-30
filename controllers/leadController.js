const { Types } = require('mongoose');
const Lead = require('../models/leadsModel');
const Employee = require('../models/employeeModel');
const { logLeadCreation, logLeadUpdate, logLeadDeletion, logLeadAssignment, logStatusChange, logCallAttempt } = require('../middlewares/activityLogger');
// ✅ NEW: Sales lead notifications (web bell + mobile FCM push)
const {
  notifyLeadAssigned,
  notifyLeadReassigned,
  notifyLeadsTransferred,
  notifySurveyAssigned,
  notifySurveySubmitted,
} = require('../services/leadNotificationService');

// AI CALLING – NEW — Tripti auto-call hook (if the module is missing, leads work exactly as before)
let aiCalling = null;
try { aiCalling = require('../modules/priya-ai-calling/src'); } catch (e) { console.warn('[ai-calling] module not loaded:', e.message); }

// ══════════════════════════════════════════════════════════════
//  HELPER: Get Current Financial Year Start Date
// ══════════════════════════════════════════════════════════════
const getCurrentFYStartDate = () => {
  const today = new Date();
  const currentYear = today.getFullYear();
  const currentMonth = today.getMonth(); // 0-11
  const fyStartYear = currentMonth < 3 ? currentYear - 1 : currentYear;
  return new Date(`${fyStartYear}-04-01T00:00:00.000Z`);
};

// ── Build IST-correct date range for a YYYY-MM-DD string ──
const getISTDayRange = (dateStr) => {
  const startIST = new Date(`${dateStr}T00:00:00+05:30`);
  const endIST   = new Date(`${dateStr}T23:59:59.999+05:30`);
  return { startOfDay: startIST, endOfDay: endIST };
};

// ── Build date $or condition ──
const buildDateCondition = (dateStr) => {
  const { startOfDay, endOfDay } = getISTDayRange(dateStr);
  return {
    $or: [
      { QUERY_TIME: { $gte: startOfDay, $lte: endOfDay } },
      { QUERY_TIME: null,              createdAt: { $gte: startOfDay, $lte: endOfDay } },
      { QUERY_TIME: { $exists: false }, createdAt: { $gte: startOfDay, $lte: endOfDay } }
    ]
  };
};

// ══════════════════════════════════════════════════════════════
// ✅ NEW: Double lead helpers — same Product + Mobile + Company name
//    Mobile: last 10 digits (+91-98765 43210 = 9876543210)
//    Company / Product: ignores capital letters, extra spaces, product order
// ══════════════════════════════════════════════════════════════
const normalizeText   = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ');
const normalizeMobile = (v) => String(v || '').replace(/\D/g, '').slice(-10);

const getDuplicateKey = (lead) => {
  const mobile   = normalizeMobile(lead.SENDER_MOBILE);
  const company  = normalizeText(lead.SENDER_COMPANY);
  const products = [...new Set(
    normalizeText(lead.QUERY_PRODUCT_NAME).split(',').map(p => p.trim()).filter(Boolean)
  )].sort().join(',');
  if (mobile.length < 6 || !company || !products) return null; // all 3 must be filled
  return `${mobile}|${company}|${products}`;
};

// Returns { duplicateKey: [matching leads] } for the given leads
const findLeadsByDuplicateKey = async (companyId, leads) => {
  const keys = new Set(leads.map(getDuplicateKey).filter(Boolean));
  if (keys.size === 0) return {};

  const mobiles = [...new Set([...keys].map(k => k.split('|')[0]))];
  const candidates = await Lead.find({
    company: new Types.ObjectId(companyId),
    SENDER_MOBILE: { $in: mobiles.map(m => new RegExp(m.split('').join('\\D*') + '\\D*$')) },
  })
    .select('SENDER_COMPANY SENDER_NAME SENDER_MOBILE QUERY_PRODUCT_NAME STATUS assignedTo createdAt')
    .populate('assignedTo', 'name')
    .sort({ createdAt: -1 })
    .lean();

  const grouped = {};
  candidates.forEach(c => {
    const key = getDuplicateKey(c);
    if (key && keys.has(key)) (grouped[key] = grouped[key] || []).push(c);
  });
  return grouped;
};

// ✅ NEW: safe search — ignores extra spaces / tabs from copy-paste, capital letters and
//    symbols like . , ( ) & -   Mobile: "+91-98765 43210" also finds "9876543210"
const buildSearchRegex = (search) => {
  const words = String(search || '').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  if (words.length === 0) return null;
  const text   = new RegExp(words.join('\\W*'), 'i');
  const digits = String(search).replace(/\D/g, '');
  const isPhone = digits.length >= 4 && /^[\d\s+().-]+$/.test(String(search).trim());
  const mobile = isPhone ? new RegExp(digits.slice(-10).split('').join('\\D*')) : text;
  return { text, mobile };
};

exports.getLeads = async (req, res) => {
  const user = req.user;
  const page  = parseInt(req.query.page)  || 1;
  const limit = parseInt(req.query.limit) || 10;
  const skip  = (page - 1) * limit;

  const companyId = new Types.ObjectId(user.company || user._id);
  const { source, date } = req.query;

  const validSources = [
    'TradeIndia', 'IndiaMart', 'Google', 'Tender', 'Exhibitions',
    'JustDial', 'Facebook', 'LinkedIn', 'Twitter', 'YouTube',
    'WhatsApp', 'Referral', 'Email Campaign', 'Cold Call',
    'Website', 'Walk-In', 'Direct', 'Other'
  ];

  try {
    if (date) {
      const test = new Date(`${date}T00:00:00+05:30`);
      if (isNaN(test.getTime())) {
        return res.status(400).json({ error: 'Invalid date format. Use YYYY-MM-DD.' });
      }
    }

    const query = { company: companyId, feasibility: 'none' };
    if (source && validSources.includes(source)) query.SOURCE = source;
    if (date) {
      const dc = buildDateCondition(date);
      query.$or = dc.$or;
    }

    const leads = await Lead.find(query)
      .populate('company', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const totalRecords = await Lead.countDocuments(query);
    const totalPages   = Math.ceil(totalRecords / limit);

    const buildCardQuery = (feasibility) => {
      const q = { company: companyId };
      if (source && validSources.includes(source)) q.SOURCE = source;
      if (feasibility) q.feasibility = feasibility;
      if (date) {
        q.$and = [buildDateCondition(date)];
      }
      return q;
    };

    const [allLeadsCount, feasibleCount, notFeasibleCount, callUnansweredCount] = await Promise.all([
      Lead.countDocuments(buildCardQuery(null)),
      Lead.countDocuments(buildCardQuery('feasible')),
      Lead.countDocuments(buildCardQuery('not-feasible')),
      Lead.countDocuments(buildCardQuery('call-unanswered')),
    ]);

    res.status(200).json({
      success: true,
      leads,
      allLeadsCount,
      notFeasibleCount,
      feasibleCount,
      callUnansweredCount,
      pagination: {
        currentPage: page,
        totalPages,
        totalRecords,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    });
  } catch (error) {
    console.error('Error fetching leads:', error);
    res.status(500).json({ error: 'Internal Server Error: ' + error.message });
  }
};

exports.getCallUnansweredLeads = async (req, res) => {
  const user  = req.user;
  const page  = parseInt(req.query.page)  || 1;
  const limit = parseInt(req.query.limit) || 10;
  const skip  = (page - 1) * limit;
  const { source, date } = req.query;

  const validSources = [
    'TradeIndia', 'IndiaMart', 'Google', 'Tender', 'Exhibitions',
    'JustDial', 'Facebook', 'LinkedIn', 'Twitter', 'YouTube',
    'WhatsApp', 'Referral', 'Email Campaign', 'Cold Call',
    'Website', 'Walk-In', 'Direct', 'Other'
  ];

  try {
    const query = {
      company: new Types.ObjectId(user.company || user._id),
      feasibility: 'call-unanswered'
    };
    if (source && validSources.includes(source)) query.SOURCE = source;
    if (date) {
      const dc = buildDateCondition(date);
      query.$or = dc.$or;
    }

    const leads = await Lead.find(query)
      .populate('company', 'name')
      .populate('assignedBy', 'name')
      .populate('assignedTo', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const totalRecords = await Lead.countDocuments(query);
    const totalPages   = Math.ceil(totalRecords / limit);

    res.status(200).json({
      success: true,
      leads,
      pagination: {
        currentPage: page,
        totalPages,
        totalRecords,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    });
  } catch (error) {
    console.error('Error fetching call unanswered leads:', error);
    res.status(500).json({ error: 'Internal Server Error: ' + error.message });
  }
};

exports.getNotFeasibleLeads = async (req, res) => {
  const user  = req.user;
  const page  = parseInt(req.query.page)  || 1;
  const limit = parseInt(req.query.limit) || 10;
  const skip  = (page - 1) * limit;
  const { source, date } = req.query;

  const validSources = [
    'TradeIndia', 'IndiaMart', 'Google', 'Tender', 'Exhibitions',
    'JustDial', 'Facebook', 'LinkedIn', 'Twitter', 'YouTube',
    'WhatsApp', 'Referral', 'Email Campaign', 'Cold Call',
    'Website', 'Walk-In', 'Direct', 'Other'
  ];

  try {
    const query = {
      company: new Types.ObjectId(user.company || user._id),
      feasibility: 'not-feasible'
    };
    if (source && validSources.includes(source)) query.SOURCE = source;
    if (date) {
      const dc = buildDateCondition(date);
      query.$or = dc.$or;
    }

    const leads = await Lead.find(query)
      .populate('company', 'name')
      .populate('assignedBy', 'name')
      .populate('assignedTo', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const totalRecords = await Lead.countDocuments(query);
    const totalPages   = Math.ceil(totalRecords / limit);

    res.status(200).json({
      success: true,
      leads,
      pagination: {
        currentPage: page,
        totalPages,
        totalRecords,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    });
  } catch (error) {
    console.error('Error fetching not feasible leads:', error);
    res.status(500).json({ error: 'Internal Server Error: ' + error.message });
  }
};

exports.getFeasibleLeads = async (req, res) => {
  const user  = req.user;
  const page  = parseInt(req.query.page)  || 1;
  const limit = parseInt(req.query.limit) || 10;
  const skip  = (page - 1) * limit;
  const { source, date, search } = req.query;

  const validSources = [
    'TradeIndia', 'IndiaMart', 'Google', 'Tender', 'Exhibitions',
    'JustDial', 'Facebook', 'LinkedIn', 'Twitter', 'YouTube',
    'WhatsApp', 'Referral', 'Email Campaign', 'Cold Call',
    'Website', 'Walk-In', 'Direct', 'Other'
  ];

  try {
    const query = {
      company: new Types.ObjectId(user.company || user._id),
      feasibility: 'feasible'
    };

    if (source && validSources.includes(source)) query.SOURCE = source;

    if (date) {
      const dc = buildDateCondition(date);
      query.$or = dc.$or;
    }

    if (search) {
      const searchRegex = new RegExp(search, 'i');
      const matchingEmployees = await Employee.find(
        { name: searchRegex },
        '_id'
      ).lean();
      const employeeIds = matchingEmployees.map(e => e._id);
      query.$or = [
        { SENDER_COMPANY: searchRegex },
        { SENDER_MOBILE:  searchRegex },
        { SENDER_NAME:    searchRegex },
        ...(employeeIds.length > 0 ? [{ assignedTo: { $in: employeeIds } }] : []),
      ];
    }

    const leads = await Lead.find(query)
      .populate('company',    'name')
      .populate('assignedBy', 'name')
      .populate('assignedTo', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const totalRecords = await Lead.countDocuments(query);
    const totalPages   = Math.ceil(totalRecords / limit);

    res.status(200).json({
      success: true,
      leads,
      pagination: {
        currentPage: page,
        totalPages,
        totalRecords,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    });
  } catch (error) {
    console.error('Error fetching feasible leads:', error);
    res.status(500).json({ error: 'Internal Server Error: ' + error.message });
  }
};

// ══════════════════════════════════════════════════════════════
// ✅ FIXED: getMyLeads - Secure $and structure prevents FY filter overwrite
// ══════════════════════════════════════════════════════════════
exports.getMyLeads = async (req, res) => {
  const user  = req.user;
  const page  = parseInt(req.query.page)  || 1;
  const limit = parseInt(req.query.limit) || 10;
  const skip  = (page - 1) * limit;

  const { source, date, status, callLeads, search, followUpToday, todayAction } = req.query;

  const validSources = [
    'TradeIndia', 'IndiaMart', 'Google', 'Tender', 'Exhibitions',
    'JustDial', 'Facebook', 'LinkedIn', 'Twitter', 'YouTube',
    'WhatsApp', 'Referral', 'Email Campaign', 'Cold Call',
    'Website', 'Walk-In', 'Direct', 'Other',
    'Dealer', 'Client Meet' // ✅ NEW
  ];

  try {
    // ── Base conditions (always applied) ──
    const baseMatch = {
      company: new Types.ObjectId(user.company || user._id),
      feasibility: 'feasible'
    };
    if (user.company && user.user !== 'company') {
      baseMatch.assignedTo = new Types.ObjectId(user._id);
    }
    if (source && validSources.includes(source)) baseMatch.SOURCE = ['Dealer', 'Client Meet'].includes(source) ? new RegExp(`^\\s*${source}\\s*$`, 'i') : source;

    // ✅ FY filter as a SEPARATE $and element — never overwritten
    const currentFYStart = getCurrentFYStartDate();
    const fyFilter = {
      $or: [
        { STATUS: { $in: ['Pending', 'Ongoing'] } },
        { STATUS: { $in: ['Won', 'Lost'] }, updatedAt: { $gte: currentFYStart } }
      ]
    };

    // ── Build $and array ──
    const andConditions = [baseMatch, fyFilter];

    if (date) {
      const test = new Date(`${date}T00:00:00+05:30`);
      if (isNaN(test.getTime())) {
        return res.status(400).json({ error: 'Invalid date format. Use YYYY-MM-DD.' });
      }
      andConditions.push(buildDateCondition(date));
    }

    if (status) {
      const validStatuses = ['Pending', 'Ongoing', 'Lost', 'Won'];
      if (validStatuses.includes(status)) {
        andConditions.push({ STATUS: status });
      } else {
        return res.status(400).json({ error: 'Invalid status filter.' });
      }
    }

    if (callLeads) {
      const validLeads = ['Hot Leads', 'Warm Leads', 'Cold Leads', 'Invalid Leads'];
      if (validLeads.includes(callLeads)) {
        andConditions.push({ callLeads: callLeads });
      }
    }

    const searchRegex = buildSearchRegex(search); // ✅ FIXED: pasted company name with spaces / symbols
    if (searchRegex) {
      const matchingEmployees = await Employee.find(
        { name: searchRegex.text }, '_id'
      ).lean();
      const employeeIds = matchingEmployees.map(e => e._id);

      andConditions.push({
        $or: [
          { SENDER_COMPANY: searchRegex.text },
          { SENDER_MOBILE: searchRegex.mobile },
          { SENDER_NAME: searchRegex.text },
          ...(employeeIds.length > 0 ? [{ assignedTo: { $in: employeeIds } }] : []),
        ]
      });
    }

    if (followUpToday === 'true' || followUpToday === true) {
      const today = new Date();
      const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0);
      const endOfToday   = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999);
      andConditions.push({ nextFollowUpDate: { $gte: startOfToday, $lt: endOfToday } });
    }

    if (todayAction === 'true') {
      const today = new Date();
      const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0);
      const endOfToday   = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999);
      andConditions.push({
        previousActions: {
          $elemMatch: {
            createdAt: { $gte: startOfToday, $lte: endOfToday }
          }
        }
      });
    }

    const query = andConditions.length === 1 ? andConditions[0] : { $and: andConditions };

    const leads = await Lead.find(query)
      .populate('company', 'name')
      .populate('assignedBy', 'name')
      .populate('assignedTo', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .exec();

    const totalRecords = await Lead.countDocuments(query);
    const totalPages   = Math.ceil(totalRecords / limit);

    // ✅ NEW: double leads on this page → { leadId: [other same leads] }
    //    (skipped for the funnel's "load all" request; an error here never breaks the list)
    const duplicateLeads = {};
    if (limit <= 100) {
      try {
        const grouped = await findLeadsByDuplicateKey(user.company || user._id, leads);
        leads.forEach(l => {
          const others = (grouped[getDuplicateKey(l)] || []).filter(d => String(d._id) !== String(l._id));
          if (others.length > 0) {
            duplicateLeads[l._id] = others.map(d => ({
              _id: d._id, STATUS: d.STATUS, assignedToName: d.assignedTo?.name || 'Not assigned',
            }));
          }
        });
      } catch (dupErr) {
        console.error('Double lead check failed (non-blocking):', dupErr.message);
      }
    }

    const cardBase = { $and: [baseMatch, fyFilter] };

    const [
      allLeadsCount, ongoingCount, winCount, pendingCount, lostCount,
      hotleadsCount, warmLeadsCount, coldLeadsCount, invalidLeadsCount
    ] = await Promise.all([
      Lead.countDocuments(cardBase),
      Lead.countDocuments({ $and: [baseMatch, fyFilter, { STATUS: 'Ongoing' }] }),
      Lead.countDocuments({ $and: [baseMatch, fyFilter, { STATUS: 'Won' }] }),
      Lead.countDocuments({ $and: [baseMatch, fyFilter, { STATUS: 'Pending' }] }),
      Lead.countDocuments({ $and: [baseMatch, fyFilter, { STATUS: 'Lost' }] }),
      Lead.countDocuments({ $and: [baseMatch, fyFilter, { callLeads: 'Hot Leads' }] }),
      Lead.countDocuments({ $and: [baseMatch, fyFilter, { callLeads: 'Warm Leads' }] }),
      Lead.countDocuments({ $and: [baseMatch, fyFilter, { callLeads: 'Cold Leads' }] }),
      Lead.countDocuments({ $and: [baseMatch, fyFilter, { callLeads: 'Invalid Leads' }] }),
    ]);

    const today2 = new Date();
    const startOfToday2 = new Date(today2.getFullYear(), today2.getMonth(), today2.getDate(), 0, 0, 0, 0);
    const endOfToday2   = new Date(today2.getFullYear(), today2.getMonth(), today2.getDate(), 23, 59, 59, 999);
    const todaysFollowUpCount = await Lead.countDocuments({
      $and: [baseMatch, fyFilter, { nextFollowUpDate: { $gte: startOfToday2, $lt: endOfToday2 } }]
    });

    const activeQuotationLeads = await Lead.find({
      $and: [baseMatch, fyFilter, { quotation: { $gt: 0 } }, { STATUS: { $nin: ['Won', 'Lost'] } }]
    }).lean();
    const totalActiveQuotationAmount = activeQuotationLeads.reduce((s, l) => s + (l.quotation || 0), 0);

    const wonLeads  = await Lead.find({ $and: [baseMatch, fyFilter, { STATUS: 'Won' }, { quotation: { $gt: 0 } }] }).lean();
    const lostLeads = await Lead.find({ $and: [baseMatch, fyFilter, { STATUS: 'Lost' }, { quotation: { $gt: 0 } }] }).lean();
    const totalWonAmount  = wonLeads.reduce((s, l) => s + (l.quotation || 0), 0);
    const totalLostAmount = lostLeads.reduce((s, l) => s + (l.quotation || 0), 0);

    res.status(200).json({
      success: true,
      leads,
      duplicateLeads, // ✅ NEW
      leadCounts: {
        allLeadsCount,
        ongogingCount: ongoingCount,
        winCount, pendingCount, lostCount,
        hotleadsCount, warmLeadsCount, coldLeadsCount, invalidLeadsCount,
        todaysFollowUpCount,
      },
      quotationFunnel: {
        totalActiveQuotationAmount,
        activeQuotationLeads,
        totalWonAmount,
        wonLeadsCount: wonLeads.length,
        totalLostAmount,
        lostLeadsCount: lostLeads.length
      },
      pagination: {
        currentPage: page,
        totalPages,
        totalRecords,
        limit,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1,
      },
    });
  } catch (error) {
    console.error('Error fetching my leads:', error);
    res.status(500).json({ error: 'Internal Server Error: ' + error.message });
  }
};

// ══════════════════════════════════════════════════════════════
// ✅ FIXED: assignLead — removed stray 'assignmas' typo,
//    removed callHistory array push to fix validation error
// ══════════════════════════════════════════════════════════════
exports.assignLead = async (req, res) => {
  try {
    const user = req.user;
    const leadId = req.params.id;
    const { feasibility, remark, assignedTo, callHistory } = req.body;

    if (!Types.ObjectId.isValid(leadId))
      return res.status(400).json({ success: false, error: 'Invalid lead ID format.' });

    const lead = await Lead.findOne({ _id: leadId, company: user.company || user._id });
    if (!lead)
      return res.status(404).json({ success: false, error: 'Lead not found.' });

    const oldAssignedTo = lead.assignedTo;
    const oldFeasibility = lead.feasibility; // ✅ NEW: to know first-time assign vs reassign

    if (
      feasibility === 'feasible' ||
      feasibility === 'not-feasible' ||
      feasibility === 'call-unanswered'
    ) {
      lead.feasibility = feasibility;
    } else {
      lead.feasibility = 'feasible';
    }

    if (assignedTo) {
      lead.assignedTo = new Types.ObjectId(assignedTo);

      if (lead.STATUS === 'Won' || lead.STATUS === 'Lost') {
        lead.STATUS = 'Ongoing';
        lead.complated = 0;
        lead.step = '1. Call Not Connect/ Callback';
        lead.remark = remark || `Reassigned from old closed status. Restarting process.`;
      }
    } else if (!lead.assignedTo) {
      lead.assignedTo = new Types.ObjectId(user._id);
    }

    lead.assignedBy = new Types.ObjectId(user._id);
    lead.assignedTime = new Date();
    lead.remark = remark || 'Reason not provided';

    // ✅ FIXED: callHistory from call-unanswered submit is a full array.
    // Each call was already individually saved via /call-attempt/:id route.
    // Do NOT push the array as a single entry — causes validation error.
    if (callHistory && Array.isArray(callHistory)) {
      // Calls already saved — only sync firstCallDate if missing
      if (!lead.firstCallDate && callHistory.length > 0) {
        lead.firstCallDate = new Date(callHistory[0].date) || new Date();
      }
      // Do NOT push/replace callHistory here
    } else if (
      callHistory &&
      typeof callHistory === 'object' &&
      !Array.isArray(callHistory) &&
      callHistory.day &&
      callHistory.attempt
    ) {
      // Legacy: single call entry with valid day + attempt fields only
      if (!lead.callHistory) lead.callHistory = [];
      lead.callHistory.push({
        day: callHistory.day,
        attempt: callHistory.attempt,
        date: callHistory.date || new Date(),
        status: callHistory.status || 'attempted',
        remarks: callHistory.remarks || '',
        attemptedBy: callHistory.attemptedBy || user._id,
      });
    }
    // If callHistory is undefined/null — do nothing (feasible / not-feasible flows)

    await lead.save();

    if (assignedTo && String(oldAssignedTo) !== String(assignedTo)) {
      const assignedEmployee = await Employee.findById(assignedTo);
      await logLeadAssignment(lead, assignedEmployee, user, req);

      // ✅ NEW: notify the sales employee who received the lead
      //    first assignment (from marketing) → "lead_assigned"
      //    already had an owner              → "lead_reassigned"
      if (oldFeasibility === 'feasible') {
        notifyLeadReassigned(lead, assignedTo, user, remark || req.body.feasibleReason);
      } else if (lead.feasibility === 'feasible') {
        notifyLeadAssigned(lead, assignedTo, user);
      }
    }

    const savedLead = await Lead.findById(lead._id)
      .populate('assignedTo', 'name')
      .populate('assignedBy', 'name');

    res.status(200).json({
      success: true,
      message: 'Lead assigned successfully.',
      data: {
        feasibility: savedLead.feasibility,
        assignedTo: savedLead.assignedTo,
        callHistory: savedLead.callHistory,
        STATUS: savedLead.STATUS,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, error: 'Internal Server Error: ' + error.message });
  }
};

exports.submiEnquiry = async (req, res) => {
  try {
    const user = req.user;
    const { id } = req.params;
    const { status, complated, step, quotation, nextFollowUpDate, previousActions, callLeads } = req.body;

    const lead = await Lead.findOne({ _id: id, company: user.company || user._id });
    if (!lead) {
      return res.status(404).json({ success: false, error: 'Lead not found.' });
    }

    if (lead.STATUS === 'Won' || lead.STATUS === 'Lost') {
      return res.status(400).json({
        success: false,
        error: `Cannot update a lead with status "${lead.STATUS}". This lead is already finalized.`
      });
    }

    if (step === '7. Quotation Submission' && quotation) lead.quotation = quotation;

    lead.STATUS           = status;
    lead.complated        = complated || 0;
    lead.step             = step;
    lead.nextFollowUpDate = nextFollowUpDate || null;
    lead.rem              = req.body.rem || lead.rem;
    if (callLeads) lead.callLeads = callLeads;

    if (previousActions && Array.isArray(previousActions)) {
      lead.previousActions = previousActions.map(action => {
        if (typeof action._id === 'string' && !Types.ObjectId.isValid(action._id)) {
          action._id = new Types.ObjectId();
        }
        return action;
      });
    } else {
      if (!lead.previousActions) lead.previousActions = [];
      lead.previousActions.push({
        _id: new Types.ObjectId(),
        status:           status || lead.STATUS,
        step:             step   || lead.step || '1. Call Not Connect/ Callback',
        nextFollowUpDate: nextFollowUpDate || lead.nextFollowUpDate,
        rem:              req.body.rem || lead.rem || '',
        completion:       complated     || lead.complated || 0,
        quotation:        quotation     || lead.quotation || 0,
        callLeads:        callLeads     || lead.callLeads || 'Warm Leads',
        actionBy: { name: user.name || 'System', userId: user._id }
      });
    }

    await lead.save();

    const updatedLead = await Lead.findById(id)
      .populate('assignedTo', 'name')
      .populate('assignedBy', 'name');

    res.status(200).json({ success: true, message: 'Enquiry submitted successfully.', data: updatedLead });
  } catch (error) {
    console.error('Error submitting enquiry:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error: ' + error.message });
  }
};

exports.createLead = async (req, res) => {
  try {
    const user = req.user;
    const {
      SENDER_NAME, SENDER_EMAIL, SENDER_MOBILE, SUBJECT, SENDER_COMPANY,
      SENDER_ADDRESS, SENDER_CITY, SENDER_STATE, SENDER_PINCODE, SENDER_COUNTRY_ISO,
      QUERY_PRODUCT_NAME, QUERY_MESSAGE, QUERY_SOURCES_NAME,
      feasibility, assignedTo, assignedBy, assignedTime, customerType, customerId, callLeads,
      projectSize, requirementType, requirementMode, surveyNeeded, surveyDetails,
      assignedSurveyEngineer, surveyEngineerAssignedAt, surveyEngineerAssignedBy,
      // ✅ NEW FIELDS
      customerPriority, industryType, industryTypeOther
    } = req.body;

    const leadData = {
      SENDER_NAME, SENDER_EMAIL, SENDER_MOBILE, SUBJECT, SENDER_COMPANY,
      SENDER_ADDRESS, SENDER_CITY, SENDER_STATE, SENDER_PINCODE, SENDER_COUNTRY_ISO,
      QUERY_PRODUCT_NAME, QUERY_MESSAGE,
      SOURCE:      QUERY_SOURCES_NAME || 'Direct',
      company:     new Types.ObjectId(user.company || user._id),
      callLeads:   callLeads || 'Warm Leads',
      callHistory: [],
      QUERY_TIME:  new Date(),
      feasibility: feasibility || 'none',
      assignedTo:  assignedTo  ? new Types.ObjectId(assignedTo)  : new Types.ObjectId(user._id),
      assignedBy:  assignedBy  ? new Types.ObjectId(assignedBy)  : new Types.ObjectId(user._id),
      assignedTime: assignedTime || new Date(),
      // ✅ NEW — save who created this lead
      createdBy:     new Types.ObjectId(user._id),
      createdByName: user.name || (user.user === 'company' ? 'Company Admin' : 'Unknown'),
    };

    if (customerType) leadData.customerType = customerType;
    if (customerId)   leadData.customerId   = new Types.ObjectId(customerId);

    // ✅ NEW FIELDS HANDLING
    if (customerPriority) leadData.customerPriority = customerPriority;
    if (industryType) {
      leadData.industryType = industryType;
      if (industryType === 'Other' && industryTypeOther) {
        leadData.industryTypeOther = industryTypeOther;
      }
    }
    // ✅ END NEW FIELDS

    if (projectSize)       leadData.projectSize       = projectSize;
    if (requirementType)   leadData.requirementType   = requirementType;
    if (requirementMode)   leadData.requirementMode   = requirementMode;
    if (surveyNeeded)      leadData.surveyNeeded      = surveyNeeded;
    if (surveyDetails) {
      leadData.surveyDetails = {
        dateTime:           surveyDetails.dateTime ? new Date(surveyDetails.dateTime) : null,
        communicatePerson:  surveyDetails.communicatePerson || '',
        communicateEmail:   surveyDetails.communicateEmail  || '',
        communicateContact: surveyDetails.communicateContact|| '',
      };
    }
    if (assignedSurveyEngineer) {
      leadData.assignedSurveyEngineer   = new Types.ObjectId(assignedSurveyEngineer);
      leadData.surveyEngineerAssignedAt = surveyEngineerAssignedAt || new Date();
      leadData.surveyEngineerAssignedBy = surveyEngineerAssignedBy ? new Types.ObjectId(surveyEngineerAssignedBy) : null;
    }

    const lead = new Lead(leadData);
    await lead.save();
    await logLeadCreation(lead, user, req);

    // AI CALLING – NEW — queue Marketing lead for Tripti (only allowed sources; never blocks or fails lead creation)
    if (aiCalling && aiCalling.onMarketingLeadCreated) {
      aiCalling.onMarketingLeadCreated(lead).catch(() => {});
    }

    // ✅ NEW: notify sales employee when a lead is created & assigned to someone else
    //    (self-assigned leads are skipped inside the service)
    if (lead.assignedTo && lead.feasibility === 'feasible') {
      notifyLeadAssigned(lead, lead.assignedTo, user);
    }
    if (lead.assignedSurveyEngineer) {
      notifySurveyAssigned(lead, lead.assignedSurveyEngineer, user);
    }

    const populatedLead = await Lead.findById(lead._id)
      .populate('assignedTo', 'name email')
      .populate('assignedBy', 'name email')
      .populate('customerId', 'custName name');

    res.status(200).json({ success: true, message: 'Lead created successfully.', data: populatedLead });
  } catch (error) {
    console.error('Error creating lead:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error: ' + error.message });
  }
};

// ══════════════════════════════════════════════════════════════
// ✅ NEW: checkDuplicateLead — only tells if the same lead already exists
// ══════════════════════════════════════════════════════════════
exports.checkDuplicateLead = async (req, res) => {
  try {
    const user = req.user;
    const { SENDER_MOBILE, SENDER_COMPANY, QUERY_PRODUCT_NAME } = req.body;
    const newLead = { SENDER_MOBILE, SENDER_COMPANY, QUERY_PRODUCT_NAME };

    const grouped    = await findLeadsByDuplicateKey(user.company || user._id, [newLead]);
    const duplicates = grouped[getDuplicateKey(newLead)] || [];

    res.status(200).json({ success: true, isDuplicate: duplicates.length > 0, duplicates });
  } catch (error) {
    console.error('Error checking duplicate lead:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error: ' + error.message });
  }
};

// ══════════════════════════════════════════════════════════════
// ✅ NEW: reopenLead — Lost → Ongoing, only by the lead's own sales employee
// ══════════════════════════════════════════════════════════════
exports.reopenLead = async (req, res) => {
  try {
    const user = req.user;
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, error: 'Invalid lead ID format.' });
    }

    const lead = await Lead.findOne({ _id: id, company: user.company || user._id });
    if (!lead) {
      return res.status(404).json({ success: false, error: 'Lead not found.' });
    }
    if (String(lead.assignedTo || '') !== String(user._id)) {
      return res.status(403).json({ success: false, error: 'Only the assigned sales employee can reopen this lead.' });
    }
    if (lead.STATUS !== 'Lost') {
      return res.status(400).json({ success: false, error: 'Only a "Lost" lead can be reopened.' });
    }

    const lostReason = lead.rem;

    lead.STATUS           = 'Ongoing';
    lead.step             = '1. Call Not Connect/ Callback';
    lead.complated        = 0;
    lead.nextFollowUpDate = null;
    lead.rem              = '';

    // Old history stays; the lost reason is kept in this new entry
    lead.previousActions.push({
      _id:              new Types.ObjectId(),
      status:           'Ongoing',
      step:             '1. Call Not Connect/ Callback',
      nextFollowUpDate: null,
      rem:              `Lead reopened from Lost.${lostReason ? ` Lost reason was: ${lostReason}` : ''}`,
      completion:       0,
      quotation:        lead.quotation || 0,
      callLeads:        lead.callLeads || 'Warm Leads',
      actionBy:         { name: user.name || 'System', userId: user._id },
      createdAt:        new Date(),
    });

    await lead.save();
    await logStatusChange(lead, 'Lost', 'Ongoing', user, req);

    res.status(200).json({ success: true, message: 'Lead reopened successfully.' });
  } catch (error) {
    console.error('Error reopening lead:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error: ' + error.message });
  }
};

exports.updateLead = async (req, res) => {
  try {
    const user = req.user;
    const { id } = req.params;
    const updateData = req.body;

    const lead = await Lead.findOne({ _id: id, company: user.company || user._id });
    if (!lead) {
      return res.status(404).json({ success: false, error: 'Lead not found.' });
    }

    if (lead.STATUS === 'Won' || lead.STATUS === 'Lost') {
      return res.status(400).json({
        success: false,
        error: `Cannot update a lead with status "${lead.STATUS}". This lead is already finalized.`
      });
    }

    const oldLeadData = lead.toObject();

    if (updateData.previousActions && Array.isArray(updateData.previousActions)) {
      const validSteps = [
        '1. Call Not Connect/ Callback', '2. Requirement Understanding',
        '3. Site Visit', '4. Online Demo', '5. Proof of Concept (POC)',
        '6. Documentation & Planning', '7. Quotation Submission',
        '8. Quotation Discussion', '9. Follow-Up Call', '10. Negotiation Call',
        '11. Negotiation Meetings', '12. Deal Status', '15. Not Feasible'
      ];
      updateData.previousActions = updateData.previousActions.map(action => {
        if (action._id && !Types.ObjectId.isValid(action._id)) action._id = new Types.ObjectId();
        if (!action.step || !validSteps.includes(action.step)) {
          action.step = action.status === 'Won' ? '12. Deal Status'
            : action.status === 'Lost' ? '15. Not Feasible'
            : '1. Call Not Connect/ Callback';
        }
        return action;
      });
    }

    Object.keys(updateData).forEach(key => {
      if (key !== '_id' && key !== 'company' && key !== 'createdAt' && key !== 'updatedAt') {
        lead[key] = updateData[key];
      }
    });

    await lead.save();
    await logLeadUpdate(oldLeadData, updateData, user, req);

    // ✅ NEW: notify newly assigned survey engineer
    if (
      updateData.assignedSurveyEngineer &&
      String(oldLeadData.assignedSurveyEngineer || '') !== String(updateData.assignedSurveyEngineer)
    ) {
      notifySurveyAssigned(lead, updateData.assignedSurveyEngineer, user);
    }

    // ✅ NEW: notify sales employee if owner changed via generic update
    if (
      updateData.assignedTo &&
      String(oldLeadData.assignedTo || '') !== String(updateData.assignedTo)
    ) {
      notifyLeadReassigned(lead, updateData.assignedTo, user);
    }

    if (updateData.STATUS && oldLeadData.STATUS !== updateData.STATUS) {
      await logStatusChange(lead, oldLeadData.STATUS, updateData.STATUS, user, req);
    }

    const updatedLead = await Lead.findById(id)
      .populate('assignedTo', 'name email')
      .populate('assignedBy', 'name email');

    res.status(200).json({ success: true, message: 'Lead updated successfully.', data: updatedLead });
  } catch (error) {
    console.error('Error updating lead:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error: ' + error.message });
  }
};

exports.deleteLead = async (req, res) => {
  try {
    const user   = req.user;
    const leadId = req.params.id;

    if (!Types.ObjectId.isValid(leadId)) {
      return res.status(400).json({ success: false, error: 'Invalid lead ID format.' });
    }

    const lead = await Lead.findOne({ _id: leadId, company: user.company || user._id });
    if (!lead) {
      return res.status(404).json({ success: false, error: 'Lead not found.' });
    }

    await logLeadDeletion(lead, user, req);
    await Lead.deleteOne({ _id: leadId, company: user.company || user._id });

    res.status(200).json({ success: true, message: 'Lead deleted successfully.' });
  } catch (error) {
    console.error('Error deleting lead:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error: ' + error.message });
  }
};

// ══════════════════════════════════════════════════════════════
// ✅ FIXED: saveMeetingLog - Block updates on closed leads
// ══════════════════════════════════════════════════════════════
exports.saveMeetingLog = async (req, res) => {
  try {
    const user   = req.user;
    const { id } = req.params;
    const { platformKey, label } = req.body;

    if (!platformKey || !label) {
      return res.status(400).json({ success: false, error: "platformKey and label are required." });
    }

    const lead = await Lead.findOne({ _id: id, company: user.company || user._id });
    if (!lead) {
      return res.status(404).json({ success: false, error: "Lead not found." });
    }

    if (lead.STATUS === 'Won' || lead.STATUS === 'Lost') {
      return res.status(400).json({
        success: false,
        error: `Cannot add meeting log to a lead with status "${lead.STATUS}". This lead is already finalized.`
      });
    }

    lead.previousActions.push({
      status:           lead.STATUS           || "Pending",
      step:             lead.step             || "1. Call Not Connect/ Callback",
      nextFollowUpDate: lead.nextFollowUpDate  || null,
      completion:       lead.complated         || 0,
      quotation:        lead.quotation         || 0,
      callLeads:        lead.callLeads         || "Warm Leads",
      rem: `[MeetingLog|${platformKey}] ${label}`,
      actionBy: {
        name:   user.name  || "System",
        userId: user._id,
      },
      createdAt: new Date(),
    });

    await lead.save();

    res.status(200).json({ success: true, message: "Meeting log saved." });
  } catch (error) {
    console.error("saveMeetingLog error:", error);
    res.status(500).json({ success: false, error: "Internal Server Error: " + error.message });
  }
};

exports.transferOwnership = async (req, res) => {
  try {
    const user = req.user;
    const { fromEmployeeId, toEmployeeId, leadIds } = req.body;

    if (!fromEmployeeId || !toEmployeeId) {
      return res.status(400).json({ success: false, error: 'Both fromEmployeeId and toEmployeeId are required.' });
    }
    if (!Types.ObjectId.isValid(fromEmployeeId) || !Types.ObjectId.isValid(toEmployeeId)) {
      return res.status(400).json({ success: false, error: 'Invalid employee ID format.' });
    }
    if (fromEmployeeId === toEmployeeId) {
      return res.status(400).json({ success: false, error: 'From and To employee cannot be the same.' });
    }
    if (!leadIds || !Array.isArray(leadIds) || leadIds.length === 0) {
      return res.status(400).json({ success: false, error: 'Please provide at least one lead ID to transfer.' });
    }

    const query = {
      company:     new Types.ObjectId(user.company || user._id),
      assignedTo:  new Types.ObjectId(fromEmployeeId),
      feasibility: 'feasible',
      _id: { $in: leadIds.map(id => new Types.ObjectId(id)) },
    };

    const result = await Lead.updateMany(query, {
      $set: {
        assignedTo:   new Types.ObjectId(toEmployeeId),
        assignedBy:   new Types.ObjectId(user._id),
        assignedTime: new Date(),
      },
    });

    // ✅ NEW: notify new owner
    if (result.modifiedCount > 0) {
      notifyLeadsTransferred(result.modifiedCount, toEmployeeId, user);
    }

    res.status(200).json({
      success: true,
      message: `Successfully transferred ${result.modifiedCount} lead${result.modifiedCount !== 1 ? 's' : ''} to the new owner.`,
      modifiedCount: result.modifiedCount,
    });
  } catch (error) {
    console.error('Error transferring ownership:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error: ' + error.message });
  }
};

exports.submitSurveyReport = async (req, res) => {
  try {
    const user = req.user;
    const { id } = req.params;
    const { status, surveyDate, cancelReason } = req.body;

    const lead = await Lead.findOne({ _id: id, company: user.company || user._id });
    if (!lead) {
      return res.status(404).json({ success: false, error: 'Lead not found.' });
    }

    if (lead.assignedSurveyEngineer && lead.assignedSurveyEngineer.toString() !== user._id.toString()) {
      if (user.user !== 'admin' && user.user !== 'company') {
        return res.status(403).json({ success: false, error: 'This lead is not assigned to you.' });
      }
    }

    let reportFileUrl  = lead.surveyReport?.reportFile  || '';
    let drawingFileUrl = lead.surveyReport?.drawingFile || '';
    let boqFileUrl     = lead.surveyReport?.boqFile     || '';

    if (req.files) {
      if (req.files.reportFile && req.files.reportFile[0]) {
        reportFileUrl = '/uploads/survey-reports/' + req.files.reportFile[0].filename;
      }
      if (req.files.drawingFile && req.files.drawingFile[0]) {
        drawingFileUrl = '/uploads/survey-reports/' + req.files.drawingFile[0].filename;
      }
      if (req.files.boqFile && req.files.boqFile[0]) {
        boqFileUrl = '/uploads/survey-reports/' + req.files.boqFile[0].filename;
      }
    }

    lead.surveyReport = {
      status:       status || 'pending',
      surveyDate:   surveyDate || new Date(),
      reportFile:   reportFileUrl,
      drawingFile:  drawingFileUrl,
      boqFile:      boqFileUrl,
      cancelReason: cancelReason || '',
      submittedAt:  new Date(),
      submittedBy:  user._id
    };

    const actionRemark = status === 'success'
      ? 'Survey completed successfully. Report, Drawing and BOQ uploaded.'
      : `Survey cancelled. Reason: ${cancelReason}`;

    if (!lead.previousActions) lead.previousActions = [];
    lead.previousActions.push({
      _id:              new Types.ObjectId(),
      status:           lead.STATUS,
      step:             '3. Site Visit',
      nextFollowUpDate: lead.nextFollowUpDate,
      rem:              actionRemark,
      completion:       status === 'success' ? 50 : lead.complated,
      quotation:        lead.quotation,
      callLeads:        lead.callLeads,
      actionBy: { name: user.name || 'Pre Sales Executive', userId: user._id },
      createdAt: new Date()
    });

    await lead.save();

    const populatedLead = await Lead.findById(lead._id)
      .populate('assignedTo', 'name email')
      .populate('assignedBy', 'name email')
      .populate('assignedSurveyEngineer', 'name email')
      .lean();

    try {
      const { surveyEngineerReportMail } = require('../mailsService/surveyEngineerReportMail');
      await surveyEngineerReportMail({
        lead: populatedLead,
        surveyEngineer: { name: user.name, email: user.email },
        status,
        cancelReason: cancelReason || '',
        surveyDate: surveyDate ? new Date(surveyDate) : new Date(),
      });
    } catch (mailErr) {
      console.error('⚠️ Survey report mail failed (non-blocking):', mailErr.message);
    }

    // ✅ NEW: tell the lead owner (sales employee) the survey is done / cancelled
    if (lead.assignedTo) {
      notifySurveySubmitted(lead, lead.assignedTo, user, status);
    }

    res.status(200).json({
      success: true,
      message: status === 'success' ? 'Survey report submitted successfully!' : 'Survey cancellation recorded.',
      data: lead.surveyReport
    });

  } catch (error) {
    console.error('Error submitting survey report:', error);
    res.status(500).json({ success: false, error: 'Internal Server Error: ' + error.message });
  }
};