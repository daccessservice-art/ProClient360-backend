// middleware/verifyTurnstile.js
// Checks the Cloudflare Turnstile token BEFORE the email/password are checked.
// Needs Node 18+ (built-in fetch).
//
// Backend .env settings:
//   TURNSTILE_ENABLED=true          -> production / live server (check is enforced)
//   TURNSTILE_ENABLED=false         -> local development (check is skipped)
//   TURNSTILE_SECRET_KEY=xxxx       -> required when enabled

const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

// Runs only on the live server. Render sets RENDER=true automatically;
// NODE_ENV=production also counts. On your own computer it is skipped,
// even if TURNSTILE_ENABLED=true is in .env.
const IS_LIVE_SERVER =
  process.env.RENDER === "true" || process.env.NODE_ENV === "production";
const TURNSTILE_ENABLED =
  process.env.TURNSTILE_ENABLED === "true" && IS_LIVE_SERVER;

if (TURNSTILE_ENABLED && !process.env.TURNSTILE_SECRET_KEY) {
  console.error("[Turnstile] TURNSTILE_ENABLED=true but TURNSTILE_SECRET_KEY is missing. Logins will be rejected.");
}
if (!TURNSTILE_ENABLED) {
  console.warn("[Turnstile] Disabled on this machine (local development). On the live server it must show as enabled.");
} else {
  console.log("[Turnstile] Enabled: every login is checked by Cloudflare.");
}

async function verifyTurnstile(req, res, next) {
  // Local development: skip the Cloudflare check
  if (!TURNSTILE_ENABLED) return next();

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
  form.append("secret", process.env.TURNSTILE_SECRET_KEY);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);

  try {
    const cfRes = await fetch(SITEVERIFY_URL, { method: "POST", body: form });
    const result = await cfRes.json();

    // The token must be valid AND come from the login form (action set in Login.js)
    if (!result.success || result.action !== "login") {
      console.warn("Turnstile failed:", result["error-codes"]);
      return res.status(403).json({
        success: false,
        error: "Security check failed. Please refresh the page and try again.",
      });
    }

    return next();
  } catch (err) {
    console.error("Turnstile verification error:", err);
    // Fail closed: if Cloudflare cannot be reached, do not allow the login
    return res.status(503).json({
      success: false,
      error: "Security check unavailable. Please try again in a minute.",
    });
  }
}

module.exports = verifyTurnstile;