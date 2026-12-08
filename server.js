const express = require('express');
const connectDB = require('./config/db');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const path = require('path');
const cron = require('node-cron');
const mongoose = require('mongoose');
const http = require('http'); // needed for WebSocket support (calling agent)

const dotenv = require('dotenv');
dotenv.config();

const { initializeDailyLeadReportScheduler } = require('./mailsService/dailyLeadReport');
const { initCallUnansweredMailScheduler } = require('./mailsService/callUnansweredMailService');
const { initializeDailyTaskSheetReportScheduler } = require('./mailsService/dailyTaskSheetReport');
const { initializeDailySalesManagerReportScheduler } = require('./mailsService/dailySalesManagerReport');
// ✅ Weekly Work Report (IT / AI / Design) every Friday 6:30 PM IST
const { initializeWeeklyWorkReportScheduler, sendWeeklyWorkReport } = require('./mailsService/weeklyWorkReport');

// ✅ NEW: Daily Project Report (7 PM IST) — all projects added today
const { initializeDailyProjectReportScheduler, sendDailyProjectReport } = require('./mailsService/dailyProjectReport');

// ✅ NEW: External ticket sync
const { syncExternalTickets } = require('./services/externalTicketSync');

const { autoMarkStaleLeads } = require('./scripts/autoMarkStaleLeads');

const employeeRoutes = require('./routes/employeeRoutes');
const authRoutes = require('./routes/authRoutes');
const adminRoutes = require('./routes/adminRoutes');
const companyRoutes = require('./routes/companyRoutes');
const customerRoutes = require('./routes/customerRoutes');
const projectRoutes = require('./routes/projectRoutes');
const taskSheetRoutes = require('./routes/taskSheetRoutes');
const taskRoutes = require('./routes/taskRoutes');
const departmentRoutes = require('./routes/departmentRoutes');
const designationRoutes = require('./routes/designationRoutes');
const actionRoutes = require('./routes/actionRoutes');
const ticketRoutes = require('./routes/ticketRoutes');
const serviceRoutes = require('./routes/serviceRoutes');
const feedbackRoutes = require('./routes/feedbackRoutes');
const serviceActionRoutes = require('./routes/serviceActionRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const webhookRoutes = require('./routes/webhooksRoutes');

const leadsRoutes = require('./routes/leadRoutes');

// ✅ NEW — LANDING PAGES (DAccess / CafeLive / WorkBridge)
const landingPagePublicRoutes = require('./routes/landingPagePublicRoutes');
const landingPageLeadRoutes   = require('./routes/landingPageLeadRoutes');

const amcRoutes = require('./routes/amcRoutes');

const inventoryRoutes = require('./routes/inventoryRoutes');

const vendorRoutes = require('./routes/vendorRoutes');

const productRoutes = require('./routes/productRoutes');

const purchaseOrderRoutes = require('./routes/purchaseOrderRoutes');

const grnRoutes = require('./routes/grnRoutes');

const qcRoutes = require('./routes/qcRoutes');

const dcRoutes = require('./routes/dcRoutes');

const mrfRoutes = require('./routes/mrfRoutes');

// ✅ NEW — Project MRF (raised from Project Master, deducts Product Master stock)
const projectMrfRoutes = require('./routes/projectMrfRoutes');

const activityLogRoutes = require('./routes/activityLogRoutes');

const exhibitionRoutes = require('./routes/exhibitionRoutes');

const accountMasterRoutes = require('./routes/accountMasterRoutes');

const projectPurchaseRoutes = require('./routes/projectPurchaseRoutes');

// WhatsApp Campaign module (product-wise, sends to Customer Master)
const campaignRoutes = require('./routes/campaignRoutes');
// ✅ NEW — Invitation Campaign (DAccess event / meeting invitations)
const invitationCampaignRoutes = require('./routes/invitationCampaignRoutes');
const enteroCampaignRoutes = require('./routes/enteroCampaignRoutes');

const customerTicketRoutes = require("./routes/customerTicketRoutes");

const customerRaiseTicketRoutes = require('./routes/customerRaiseTicketRoutes');

const callLogRoutes = require('./routes/callLogRoutes');

const oldAMCHistoryRoutes = require('./routes/oldAMCHistoryRoutes');

// ✅ NEW — AMC Call Log (call customer regarding AMC + remark + call history)
const amcCallLogRoutes = require('./routes/amcCallLogRoutes');

// Project Task Agent (suggest-assignees / suggest-tester / my-focus)
const projectTaskAgentRoutes = require('./routes/projectTaskAgentRoutes');

const reportRoutes = require('./routes/reportRoutes');

// ✅ NEW — Sales Target (HR sets targets, sales dashboard shows PO achievement + incentive)
const salesTargetRoutes = require('./routes/salesTargetRoutes');

// ✅ AI Calling Agent — now on Exotel (Deepgram + Claude + ElevenLabs unchanged)
const exotelCallingRoutes = require('./routes/exotelCallingRoutes');
const { attachExotelMediaStream } = require('./services/exotelMediaStream');

// ✅✅ NEW — proclient360 Android push notifications (separate Firebase app, old notifications untouched)
const proclientRoutes = require('./proclient/proclientRoutes');


console.log('Initializing daily Sales Manager report scheduler...');
initializeDailySalesManagerReportScheduler();

const app = express();

// wrap Express in a raw HTTP server so we can attach a WebSocket
// for live call audio. Everything else about `app` stays identical.
const httpServer = http.createServer(app);
attachExotelMediaStream(httpServer);

const PORT = process.env.PORT || 5443;

const startServer = async () => {
  try {
    console.log('Starting Server...');
    console.log('Environment:', process.env.NODE_ENV || 'development');
    console.log('Port:', PORT);

    await connectDB();
    
    // ===== FORCE DROP OLD QC ASSET INDEXES =====
    const db = mongoose.connection.db;
    if (db) {
      try {
        await db.collection('qualityinspections').dropIndex('items.assets.assetId_1');
        console.log('✅ Dropped old items.assets.assetId_1 index');
      } catch (e) {
        // Ignore error if index doesn't exist
      }
      try {
        await db.collection('qualityinspections').dropIndex('items.assets.qrCodeData_1');
        console.log('✅ Dropped old items.assets.qrCodeData_1 index');
      } catch (e) {
        // Ignore error if index doesn't exist
      }

      // allow duplicate vendor emails — drop old unique email indexes
      try {
        await db.collection('vendors').dropIndex('email_1');
        console.log('✅ Dropped old unique email_1 index on vendors');
      } catch (e) {
        console.log('ℹ️ email_1 index not found (already dropped or never existed)');
      }
      try {
        await db.collection('vendors').dropIndex('email_1_company_1');
        console.log('✅ Dropped old unique email_1_company_1 index on vendors');
      } catch (e) {
        console.log('ℹ️ email_1_company_1 index not found (already dropped or never existed)');
      }
    }
    // ===== END INDEX FIX =====

    console.log('Initializing daily lead report scheduler...');
    initializeDailyLeadReportScheduler();

    console.log('Initializing call unanswered mail scheduler...');
    initCallUnansweredMailScheduler();

    console.log('Initializing daily task sheet report scheduler...');
    initializeDailyTaskSheetReportScheduler();        

    // ✅ Weekly Work Report (Friday 6:30 PM IST)
    console.log('Initializing weekly work report scheduler...');
    initializeWeeklyWorkReportScheduler();

    // ✅ one-time TEST send on server start.
    // Set WEEKLY_REPORT_TEST_ON_START=true in .env, restart once, check mails,
    // then REMOVE it (otherwise every restart sends the report again).
    if (process.env.WEEKLY_REPORT_TEST_ON_START === 'true') {
      console.log('🧪 WEEKLY_REPORT_TEST_ON_START=true — sending weekly report now (test)...');
      sendWeeklyWorkReport(true).catch(err => console.error('Weekly report test failed:', err.message));
    }

    // ✅ NEW: Daily Project Report (7:00 PM IST)
    console.log('Initializing daily project report scheduler...');
    initializeDailyProjectReportScheduler();

    // ✅ one-time TEST send on server start.
    // Set PROJECT_REPORT_TEST_ON_START=true in .env, restart once, check mails,
    // then REMOVE it (otherwise every restart sends the report again).
    if (process.env.PROJECT_REPORT_TEST_ON_START === 'true') {
      console.log('🧪 PROJECT_REPORT_TEST_ON_START=true — sending project report now (test)...');
      sendDailyProjectReport().catch(err => console.error('Project report test failed:', err.message));
    }
    
    console.log('Initializing auto-mark stale leads scheduler...');
    cron.schedule('0 2 * * *', async () => {
      console.log('Running scheduled auto-mark stale leads job...');
      try {
        const result = await autoMarkStaleLeads();
        console.log('Scheduled auto-mark result:', result);
      } catch (error) {
        console.error('Error in scheduled auto-mark job:', error);
      }
    });

    console.log('Running initial auto-mark stale leads check...');
    try {
      const result = await autoMarkStaleLeads();
      console.log('Initial auto-mark result:', result);
    } catch (error) {
      console.error('Error in initial auto-mark:', error);
    }

    // ✅ NEW: External ticket sync (every minute)
    console.log('Initializing external ticket sync...');
    cron.schedule('* * * * *', () => syncExternalTickets());
    syncExternalTickets();

    httpServer.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
      console.log(`🎙️  Exotel calling agent ready — outbound: /api/exotel-calling/make-call`);
    });
  } catch (error) {
    console.error('Failed to start server:', error);
    process.exit(1);
  }
};

// ✅ NEW — LANDING PAGES: PUBLIC submit API (must be BEFORE global cors)
// Open CORS because landing pages are on other domains; protected by x-api-key + allowed domain/IP
app.set('trust proxy', 1);
app.use(
  '/api/public/landing-leads',
  cors({ origin: '*', methods: 'POST,OPTIONS', allowedHeaders: ['Content-Type', 'x-api-key'] }),
  express.json({ limit: '20kb' }),
  landingPagePublicRoutes
);

app.use(cors({
  origin: ["https://pms-front-qvyb.onrender.com", "http://localhost:3000", "https://proclient360.com"],
  credentials: true,
  methods: "GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS",
  allowedHeaders: ["Content-Type", "Authorization"],
  exposedHeaders: ["Content-Disposition", "X-Total-Count"]
}));

app.use('/api/customer/export', cors({
  origin: ["https://pms-front-qvyb.onrender.com", "http://localhost:3000", "https://proclient360.com"],
  credentials: true,
  methods: "GET,OPTIONS",
  allowedHeaders: ["Content-Type", "Authorization"],
  exposedHeaders: ["Content-Disposition"]
}));

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(cookieParser());

app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ${req.method} ${req.url}`);
  next();
});

app.use(express.static(path.join(__dirname, 'frontend/build')));


app.get('/api', (req, res) => {
  res.json({ message: 'Server is Up and Running...' });
});

app.use('/api/employee', employeeRoutes);

app.use('/api', authRoutes);

app.use('/api/admin', adminRoutes);

app.use('/api/company', companyRoutes);

app.use('/api/customer', customerRoutes);

app.use('/api/project', projectRoutes);

app.use('/api/tasksheet', taskSheetRoutes);

app.use('/api/task', taskRoutes);

app.use('/api/designation',designationRoutes);

app.use('/api/department',departmentRoutes);

app.use('/api/action', actionRoutes);

app.use('/api/ticket', ticketRoutes);

// ✅ NEW (eye button route): full details of external tickets
app.use('/api/external-ticket', require('./routes/externalTicketRoutes'));

app.use("/api/customer-ticket", customerTicketRoutes);

app.use('/api/customer-raise-ticket', customerRaiseTicketRoutes);

app.use('/api/callLog', callLogRoutes);

app.use('/api/service', serviceRoutes);

app.use('/api/serviceReview', require('./routes/serviceReviewRoutes'));

app.use('/api/hrReview', require('./routes/hrReviewRoutes'));

app.use('/api/serviceAction', serviceActionRoutes);

app.use('/api/feedback', feedbackRoutes);

app.use('/api/notification', notificationRoutes);

app.use('/api/webhook', webhookRoutes);

console.log('Registering /api/leads routes...');
app.use('/api/leads', leadsRoutes);
console.log('Lead routes registered at /api/leads');

// ✅ NEW — LANDING PAGES: CRM side (login required)
app.use('/api/landing-leads', landingPageLeadRoutes);
console.log('Landing page lead routes registered at /api/landing-leads');

console.log('Registering /api/activity routes...');
app.use('/api/activity', activityLogRoutes);
console.log('Activity routes registered at /api/activity');

app.use('/api/tradeIndia', require('./routes/tradeIndiaRoutes'));
app.use('/api/amc', amcRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/vendor', vendorRoutes);
app.use('/api/product', productRoutes);
app.use('/api/purchaseOrder', purchaseOrderRoutes);
app.use('/api/grn', grnRoutes);
app.use('/api/qc', qcRoutes);
app.use('/api/dc', dcRoutes);
app.use('/api/mrf', mrfRoutes);
app.use('/api/project-mrf', projectMrfRoutes); // ✅ NEW — Project MRF
app.use('/api/exhibition', exhibitionRoutes);
app.use('/api/account', accountMasterRoutes);
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));
app.use('/api/projectPurchase', projectPurchaseRoutes);
app.use('/api/old-amc-history', oldAMCHistoryRoutes);

// ✅ NEW — AMC Call Log routes
console.log('Registering /api/amc-call-log routes...');
app.use('/api/amc-call-log', amcCallLogRoutes);
console.log('AMC Call Log routes registered at /api/amc-call-log');

console.log('Registering /api/campaigns routes...');
app.use('/api/campaigns', campaignRoutes);
console.log('Campaign routes registered at /api/campaigns');
app.use('/api/invitation-campaigns', invitationCampaignRoutes);
console.log('Invitation campaign routes registered at /api/invitation-campaigns');
app.use('/api/entero-campaigns', enteroCampaignRoutes);
console.log('Entero campaign routes registered at /api/entero-campaigns');

app.use('/api/project-task-agent', projectTaskAgentRoutes);
app.use('/api/reports', reportRoutes);

// ✅ NEW — Sales Target routes
app.use('/api/sales-target', salesTargetRoutes);

// ✅ AI Calling Agent routes — Exotel (replaces old Twilio callingAgentRoutes)
console.log('Registering /api/exotel-calling routes...');
app.use('/api/exotel-calling', exotelCallingRoutes);
console.log('Exotel calling agent routes registered at /api/exotel-calling');

// ✅✅ NEW — proclient360 Android notification routes (old /api/notification untouched)
console.log('Registering /api/proclient routes...');
app.use('/api/proclient', proclientRoutes);
console.log('Proclient360 notification routes registered at /api/proclient');

app.use('/api/location', require('./routes/locationRoutes'));

// AI CALLING – NEW — Tripti (Bolna) AI calling agent for Marketing Master
// API: /api/ai-calling/marketing/*   Bolna webhook: /webhooks/bolna?token=WEBHOOK_SECRET
try {
  const { mountAiCalling } = require('./modules/priya-ai-calling/src');
  const { isLoggedIn } = require('./middlewares/auth');
  mountAiCalling(app, {
    auth: isLoggedIn,
    marketingLeadModel: require('./models/leadsModel'),
    dashboardPath: null,
  });
  console.log('AI calling agent (Tripti) registered at /api/ai-calling');
} catch (e) {
  console.error('[ai-calling] module not loaded:', e.message);
}


app.use((err, req, res, next) => {  
  console.error('Error:', err);
  res.status(500).json({ error: 'Internal Server Error: ' + err.message });
});

app.use('/api/*', (req, res, next) => {
  console.error('API Route Not Found:', req.originalUrl);
  res.status(404).json({ 
    error: 'API Route Not Found',
    path: req.originalUrl,
    message: `The endpoint ${req.originalUrl} does not exist on this server.`
  });
});

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'frontend/build', 'index.html')); 
});

app.use((err, req, res, next) => {
  console.error('Unhandled Error:', err);
  res.status(500).json({
    message: 'Something went wrong, please try again later.',
    error: process.env.NODE_ENV === 'development' ? err.message : undefined
  });
});

startServer();