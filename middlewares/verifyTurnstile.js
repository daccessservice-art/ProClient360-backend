// middlewares/verifyTurnstile.js
// Checks the Cloudflare Turnstile token BEFORE the email/password are checked.
// Needs Node 18+ (built-in fetch).
//
// Backend .env settings:
//   TURNSTILE_ENABLED=true     -> check is enforced on the live server
//   TURNSTILE_SECRET_KEY=xxxx  -> required when enabled
//   NODE_ENV=production        -> marks this machine as the live server
//
// On your own computer (no NODE_ENV=production) the check is skipped,
// even if TURNSTILE_ENABLED=true is in .env.

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

// Read settings at request time, so it works no matter when dotenv is loaded
function getSettings() {
  const isLiveServer =
    process.env.RENDER === "true" || process.env.NODE_ENV === "production";
  return {
    enabled: process.env.TURNSTILE_ENABLED === "true" && isLiveServer,
    secret: process.env.TURNSTILE_SECRET_KEY,
  };
}

let statusLogged = false;
function logStatusOnce(settings) {
  if (statusLogged) return;
  statusLogged = true;
  if (!settings.enabled) {
    console.warn("[Turnstile] Disabled on this machine (local development). On the live server it must show as enabled.");
  } else if (!settings.secret) {
    console.error("[Turnstile] Enabled but TURNSTILE_SECRET_KEY is missing. Logins will be rejected.");
  } else {
    console.log("[Turnstile] Enabled: every login is checked by Cloudflare.");
  }
}

async function verifyTurnstile(req, res, next) {
  const settings = getSettings();
  logStatusOnce(settings);

  // Local development: skip the Cloudflare check
  if (!settings.enabled) return next();

  // Frontend (useAuth.js) sends the Cloudflare token as "tokenCF"
  const token = req.body && (req.body.tokenCF || req.body.captchaToken);

  if (!token) {
    return res.status(400).json({
      success: false,
      error: "Security check missing. Please refresh the page and try again.",
    });
  }

  // Real visitor IP when the site is behind Cloudflare
  const ip = req.headers["cf-connecting-ip"] || req.ip;

  const form = new URLSearchParams();
  form.append("secret", settings.secret || "");
  form.append("response", token);
  if (ip) form.append("remoteip", ip);

  try {
    const cfRes = await fetch(SITEVERIFY_URL, { method: "POST", body: form });
    const result = await cfRes.json();

    // The token must be valid AND come from the login form (action set in Login.js)
    if (!result.success || result.action !== "login") {
      console.warn("[Turnstile] Failed:", result["error-codes"]);
      return res.status(403).json({
        success: false,
        error: "Security check failed. Please refresh the page and try again.",
      });
    }

    return next();
  } catch (err) {
    console.error("[Turnstile] Verification error:", err);
    // Fail closed: if Cloudflare cannot be reached, do not allow the login
    return res.status(503).json({
      success: false,
      error: "Security check unavailable. Please try again in a minute.",
    });
  }
}

module.exports = verifyTurnstile;