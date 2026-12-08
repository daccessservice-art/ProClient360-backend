const cron = require('node-cron');
const transporter = require('./emailTransporter');
const Project = require('../models/projectModel');
const Employee = require('../models/employeeModel');
const Designation = require('../models/designationModel');

let Company = null;
try { Company = require('../models/companyModel'); } catch (e) { Company = null; }

// ══════════════════════════════════════════════════════════════
//  CONFIG
// ══════════════════════════════════════════════════════════════
// TEST MODE is ON by default → mail goes ONLY to the 2 test emails.
// For live: add  PROJECT_REPORT_TEST_MODE=false  in .env and restart.
const TEST_MODE = process.env.PROJECT_REPORT_TEST_MODE !== 'false';
const TEST_RECIPIENTS = ['nilkanth@daccess.co', 'namrata@daccess.co'];

// LIVE recipients (by designation)
const targetDesignationNames = [
  'Director Customer Delight',
  'CEO',
  'Director Digi Solution',
  'Junior Software Developer',
  'Executive Director-Project',
];

// Live mode: send mail even if no project was added today? (test mode always sends)
const SEND_IF_EMPTY_LIVE = false;

// ══════════════════════════════════════════════════════════════
//  HELPERS
// ══════════════════════════════════════════════════════════════
const esc = (val) => {
  if (val === undefined || val === null) return '';
  return String(val)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
};
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const formatIST = (date) => {
  if (!date) return 'N/A';
  const d = new Date(date);
  if (isNaN(d.getTime())) return 'N/A';
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
};
const formatTimeIST = (date) => {
  if (!date) return 'N/A';
  const d = new Date(date);
  if (isNaN(d.getTime())) return 'N/A';
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
};
const formatAmount = (val) => {
  const num = Number(val);
  if (!num || num <= 0) return '₹0.00';
  return '₹' + num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const pct = (val) => `${Number(val) || 0}%`;

// Today 00:00 → tomorrow 00:00 in IST
const getISTDayRange = (base = new Date()) => {
  const IST = 5.5 * 60 * 60 * 1000;
  const ist = new Date(base.getTime() + IST);
  const startUTC = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST;
  return { start: new Date(startUTC), end: new Date(startUTC + 24 * 60 * 60 * 1000) };
};

const statusBadge = (status) => {
  const map = {
    Upcoming:  { bg: '#dbeafe', color: '#1e40af' },
    Inprocess: { bg: '#fef3c7', color: '#92400e' },
    Completed: { bg: '#d1fae5', color: '#065f46' },
  };
  const s = map[status] || { bg: '#e5e7eb', color: '#374151' };
  return `<span style="display:inline-block;background:${s.bg};color:${s.color};padding:3px 10px;border-radius:12px;font-size:12px;font-weight:700;">${esc(status || 'N/A')}</span>`;
};
const approvalBadge = (status) => {
  const map = {
    Approved: { bg: '#d1fae5', color: '#065f46', label: '✅ Approved' },
    Rejected: { bg: '#fee2e2', color: '#991b1b', label: '❌ Rejected' },
    Pending:  { bg: '#fef3c7', color: '#92400e', label: '⏳ Pending Approval' },
  };
  const s = map[status || 'Approved'] || map.Pending;
  return `<span style="display:inline-block;background:${s.bg};color:${s.color};padding:3px 10px;border-radius:12px;font-size:12px;font-weight:700;">${s.label}</span>`;
};

const row = (label, value) => `
  <tr>
    <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;background:#f9fafb;font-weight:600;color:#374151;width:36%;font-size:13px;">${label}</td>
    <td style="padding:8px 12px;border-bottom:1px solid #e5e7eb;color:#1e293b;font-size:13px;">${value}</td>
  </tr>`;

const sectionTitle = (t) => `
  <h3 style="font-size:14px;font-weight:700;color:#1e3a5f;border-left:4px solid #2563eb;padding-left:10px;margin:18px 0 8px;">${t}</h3>`;

// ══════════════════════════════════════════════════════════════
//  PROJECT CARD (all details of one project)
// ══════════════════════════════════════════════════════════════
const buildProjectCard = (p, index) => {
  const customer = p.custId || {};
  const creator = p.createdBy || {};
  const addr = p.Address || {};
  const fullAddress = [addr.add, addr.city, addr.state, addr.country, addr.pincode]
    .filter(v => v !== undefined && v !== null && String(v).trim() !== '')
    .map(esc).join(', ') || 'N/A';

  const totalPay = (Number(p.advancePay) || 0) + (Number(p.payAgainstDelivery) || 0) + (Number(p.payAfterCompletion) || 0);

  const poBtn = p.POCopy
    ? `<a href="${esc(p.POCopy)}" target="_blank" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;padding:5px 12px;border-radius:6px;font-size:12px;font-weight:600;">📄 View PO Copy</a>`
    : '<span style="color:#9ca3af;">Not uploaded</span>';

  return `
  <div style="border:1px solid #cbd5e1;border-radius:10px;margin:18px 0;overflow:hidden;">
    <div style="background:#1e3a5f;color:#fff;padding:10px 16px;font-size:14px;font-weight:700;">
      #${index} &nbsp; ${esc(p.name)}
      <span style="float:right;font-weight:500;font-size:12px;color:#bfdbfe;">Added at ${formatTimeIST(p.createdAt)}</span>
    </div>
    <div style="padding:6px 14px 14px;">
      ${sectionTitle('📁 Project Details')}
      <table style="width:100%;border-collapse:collapse;border:1px solid #e5e7eb;">
        ${row('Added By', `<strong>${esc(creator.name || 'Unknown')}</strong>${creator.email ? ` <span style="color:#6b7280;">(${esc(creator.email)})</span>` : ''}`)}
        ${row('Category', esc(p.category || 'N/A'))}
        ${row('Project Status', statusBadge(p.projectStatus))}
        ${row('Approval Status', approvalBadge(p.approvalStatus))}
        ${row('Completion Level', pct(p.completeLevel))}
        ${row('Start Date', formatIST(p.startDate))}
        ${row('End Date (Expected)', formatIST(p.endDate))}
        ${row('Actual Completion Date', p.actualCompletionDate ? formatIST(p.actualCompletionDate) : '—')}
      </table>

      ${sectionTitle('👤 Customer Details')}
      <table style="width:100%;border-collapse:collapse;border:1px solid #e5e7eb;">
        ${row('Customer Name', `<strong>${esc(customer.custName || 'N/A')}</strong>`)}
        ${row('Customer Email', esc(customer.email || 'N/A'))}
        ${row('Customer Phone', esc(customer.phoneNumber1 || 'N/A'))}
        ${row('Site Address', fullAddress)}
      </table>

      ${sectionTitle('🧾 Purchase Order')}
      <table style="width:100%;border-collapse:collapse;border:1px solid #e5e7eb;">
        ${row('PO Number', `<strong>${esc(p.purchaseOrderNo || 'N/A')}</strong>`)}
        ${row('PO Date', formatIST(p.purchaseOrderDate))}
        ${row('PO Value (Without GST)', `<strong>${formatAmount(p.purchaseOrderValue)}</strong>`)}
        ${row('PO Copy', poBtn)}
      </table>

      ${sectionTitle('💰 Payment Terms')}
      <table style="width:100%;border-collapse:collapse;border:1px solid #e5e7eb;">
        ${row('Advance Payment', pct(p.advancePay))}
        ${row('Pay Against Delivery', pct(p.payAgainstDelivery))}
        ${row('Pay After Completion', pct(p.payAfterCompletion))}
        ${row('Retention', `${pct(p.retention)} &nbsp;(${Number(p.retentionDays) || 0} days)`)}
        ${row('Total (excluding Retention)', `<strong>${totalPay}%</strong>`)}
      </table>

      ${p.remark ? `${sectionTitle('📝 Remark')}<div style="font-size:13px;color:#1e293b;padding:4px 2px;">${esc(p.remark)}</div>` : ''}
    </div>
  </div>`;
};

// ══════════════════════════════════════════════════════════════
//  FULL EMAIL HTML
// ══════════════════════════════════════════════════════════════
const buildEmailHtml = (projects, companyName, dayStart) => {
  // group by employee
  const byEmp = {};
  projects.forEach(p => {
    const id = String(p.createdBy?._id || 'unknown');
    if (!byEmp[id]) byEmp[id] = { name: p.createdBy?.name || 'Unknown', count: 0, value: 0 };
    byEmp[id].count += 1;
    byEmp[id].value += Number(p.purchaseOrderValue) || 0;
  });
  const empRows = Object.values(byEmp).sort((a, b) => b.count - a.count);
  const totalValue = projects.reduce((s, p) => s + (Number(p.purchaseOrderValue) || 0), 0);
  const pendingCount = projects.filter(p => (p.approvalStatus || 'Approved') === 'Pending').length;

  const empTable = empRows.length
    ? `<table style="width:100%;border-collapse:collapse;border:1px solid #e5e7eb;font-size:13px;">
        <tr style="background:#1e3a5f;color:#fff;">
          <th style="padding:8px;text-align:left;">Employee</th>
          <th style="padding:8px;text-align:center;">Projects Added</th>
          <th style="padding:8px;text-align:right;">Total PO Value</th>
        </tr>
        ${empRows.map((e, i) => `
        <tr style="background:${i % 2 ? '#f9fafb' : '#fff'};">
          <td style="padding:8px;border-top:1px solid #e5e7eb;"><strong>${esc(e.name)}</strong></td>
          <td style="padding:8px;border-top:1px solid #e5e7eb;text-align:center;">${e.count}</td>
          <td style="padding:8px;border-top:1px solid #e5e7eb;text-align:right;">${formatAmount(e.value)}</td>
        </tr>`).join('')}
      </table>`
    : '';

  const body = projects.length
    ? `
      <h2 style="font-size:16px;color:#1e3a5f;margin:22px 0 8px;">👥 Employee-wise Summary</h2>
      ${empTable}
      <h2 style="font-size:16px;color:#1e3a5f;margin:26px 0 0;">📋 Project-wise Full Details</h2>
      ${projects.map((p, i) => buildProjectCard(p, i + 1)).join('')}`
    : `<div style="text-align:center;padding:40px 10px;color:#6b7280;font-size:15px;">
         No new project was added today.
       </div>`;

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Daily Project Report</title></head>
<body style="font-family:'Segoe UI',Tahoma,Verdana,sans-serif;margin:0;padding:20px;background:#f5f7fa;">
  <div style="max-width:860px;margin:0 auto;background:#fff;border-radius:10px;overflow:hidden;box-shadow:0 4px 6px rgba(0,0,0,0.1);">

    <table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:linear-gradient(135deg,#1e3a5f 0%,#2563eb 100%);">
      <tr><td align="center" style="padding:26px;">
        <h1 style="margin:0;font-size:23px;font-weight:700;color:#fff;">📊 Daily Project Report</h1>
        <p style="margin:8px 0 0;font-size:14px;color:#bfdbfe;">${esc(companyName)} &nbsp;|&nbsp; ${formatIST(dayStart)}</p>
        ${TEST_MODE ? '<p style="margin:8px 0 0;font-size:12px;color:#fde68a;">🧪 TEST MODE — sent only to test recipients</p>' : ''}
      </td></tr>
    </table>

    <div style="padding:24px 28px;">
      <table width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;border-spacing:8px;">
        <tr>
          <td width="33%" style="background:#EFF6FF;border-left:4px solid #3b82f6;border-radius:8px;padding:14px 10px;text-align:center;">
            <div style="font-size:22px;font-weight:800;color:#1e40af;">${projects.length}</div>
            <div style="color:#6b7280;font-size:11px;font-weight:600;text-transform:uppercase;margin-top:4px;">Projects Added Today</div>
          </td>
          <td width="33%" style="background:#ECFDF5;border-left:4px solid #10b981;border-radius:8px;padding:14px 10px;text-align:center;">
            <div style="font-size:18px;font-weight:800;color:#065f46;">${formatAmount(totalValue)}</div>
            <div style="color:#6b7280;font-size:11px;font-weight:600;text-transform:uppercase;margin-top:4px;">Total PO Value</div>
          </td>
          <td width="33%" style="background:#FFF7ED;border-left:4px solid #f97316;border-radius:8px;padding:14px 10px;text-align:center;">
            <div style="font-size:22px;font-weight:800;color:#9a3412;">${pendingCount}</div>
            <div style="color:#6b7280;font-size:11px;font-weight:600;text-transform:uppercase;margin-top:4px;">Pending Approval</div>
          </td>
        </tr>
      </table>

      ${body}
    </div>

    <div style="background:#f9fafb;padding:16px;text-align:center;font-size:12px;color:#6b7280;border-top:1px solid #e5e7eb;">
      <p style="margin:2px 0;">© ${new Date().getFullYear()} ProClient360. All rights reserved.</p>
      <p style="margin:2px 0;">Automated mail — sent daily at 7:00 PM IST with all projects added in Project Master that day.</p>
    </div>
  </div>
</body></html>`;
};

// ══════════════════════════════════════════════════════════════
//  SEND
// ══════════════════════════════════════════════════════════════
const sendEmailInBatches = async (recipients, mailOptions, companyName) => {
  const MAX = 5;
  const batches = [];
  for (let i = 0; i < recipients.length; i += MAX) batches.push(recipients.slice(i, i + MAX));

  for (let i = 0; i < batches.length; i++) {
    const opts = {
      ...mailOptions,
      to: batches[i].join(','),
      subject: batches.length > 1 ? `${mailOptions.subject} [${i + 1}/${batches.length}]` : mailOptions.subject,
    };
    try {
      await new Promise((resolve, reject) =>
        transporter.sendMail(opts, (err, info) => (err ? reject(err) : resolve(info)))
      );
      console.log(`✅ Daily project report batch ${i + 1}/${batches.length} sent (${companyName}) → ${batches[i].join(', ')}`);
      if (i < batches.length - 1) await new Promise(r => setTimeout(r, 3000));
    } catch (err) {
      console.error(`❌ Daily project report batch ${i + 1} failed (${companyName}):`, err.message);
    }
  }
};

const getCompanyName = async (companyId) => {
  try {
    if (Company && companyId) {
      const c = await Company.findById(companyId).select('name').lean();
      if (c?.name) return c.name;
    }
  } catch (e) { /* ignore */ }
  return 'Your Company';
};

const getLiveRecipients = async (companyId) => {
  const designations = await Designation.find({
    name: { $in: targetDesignationNames.map(n => new RegExp(`^${escapeRegex(n)}$`, 'i')) },
  }).select('_id');
  const ids = designations.map(d => d._id);
  if (!ids.length) return [];

  const emps = await Employee.find({
    company: companyId,
    designation: { $in: ids },
    email: { $exists: true, $ne: '' },
  }).select('email').lean();

  return [...new Set(emps.map(e => (e.email || '').trim()).filter(e => e.includes('@')))];
};

// ══════════════════════════════════════════════════════════════
//  MAIN
// ══════════════════════════════════════════════════════════════
const sendDailyProjectReport = async () => {
  try {
    const { start, end } = getISTDayRange();
    console.log(`[dailyProjectReport] Running for ${start.toISOString()} → ${end.toISOString()} | TEST_MODE=${TEST_MODE}`);

    const companyIds = await Project.distinct('company', { createdAt: { $gte: start, $lt: end } });

    // Test mode: even if no project today, send one sample mail so you can verify
    if (companyIds.length === 0) {
      if (TEST_MODE) {
        const html = buildEmailHtml([], 'Test', start);
        await sendEmailInBatches(TEST_RECIPIENTS, {
          from: `ProClient360 <${process.env.EMAIL}>`,
          subject: `📊 Daily Project Report — ${formatIST(start)} — 0 new project(s) [TEST]`,
          html,
        }, 'Test');
      } else {
        console.log('[dailyProjectReport] No project added today, mail skipped');
      }
      return true;
    }

    for (const companyId of companyIds) {
      const projects = await Project.find({
        company: companyId,
        createdAt: { $gte: start, $lt: end },
      })
        .populate('custId', 'custName email phoneNumber1')
        .populate({ path: 'createdBy', model: 'Employee', select: 'name email' })
        .sort({ createdAt: 1 })
        .lean();

      if (!projects.length && !SEND_IF_EMPTY_LIVE && !TEST_MODE) continue;

      const recipients = TEST_MODE ? TEST_RECIPIENTS : await getLiveRecipients(companyId);
      if (!recipients.length) {
        console.log(`[dailyProjectReport] No recipients for company ${companyId}, skipped`);
        continue;
      }

      const companyName = await getCompanyName(companyId);
      const html = buildEmailHtml(projects, companyName, start);

      await sendEmailInBatches(recipients, {
        from: `ProClient360 <${process.env.EMAIL}>`,
        subject: `📊 Daily Project Report — ${formatIST(start)} — ${projects.length} new project(s)${TEST_MODE ? ' [TEST]' : ''}`,
        html,
      }, companyName);
    }
    return true;
  } catch (error) {
    console.error('[dailyProjectReport] Error:', error.message);
    return false;
  }
};

// Every day 7:00 PM IST
const initializeDailyProjectReportScheduler = () => {
  cron.schedule('0 19 * * *', () => {
    console.log('⏰ 7 PM — running daily project report...');
    sendDailyProjectReport();
  }, { timezone: 'Asia/Kolkata' });
  console.log(`✅ Daily project report scheduler ready (7:00 PM IST) | TEST_MODE=${TEST_MODE}`);
};

module.exports = { initializeDailyProjectReportScheduler, sendDailyProjectReport };