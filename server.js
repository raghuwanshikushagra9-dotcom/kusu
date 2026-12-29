require("dotenv").config();

const express = require("express");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const OpenAI = require("openai");
const { fal } = require("@fal-ai/client");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const db = require("./database");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === "production";
const SESSION_SECRET = process.env.SESSION_SECRET || "";

if (isProduction && SESSION_SECRET.length < 32) {
  throw new Error("SESSION_SECRET must be at least 32 characters in production.");
}

const generatedDir = path.join(__dirname, "public", "generated");
fs.mkdirSync(generatedDir, { recursive: true });

app.use(helmet({
  crossOriginResourcePolicy: { policy: "same-origin" },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "https:"],
      mediaSrc: ["'self'", "https:"],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: isProduction ? [] : null
    }
  }
}));
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
const generationLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 15, standardHeaders: true, legacyHeaders: false });

const sha256 = value => crypto.createHash("sha256").update(value).digest("hex");
const randomToken = () => crypto.randomBytes(32).toString("hex");

function createSession(res, userId) {
  const token = randomToken();
  const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
  db.prepare("INSERT INTO sessions(token_hash, user_id, expires_at) VALUES(?,?,?)")
    .run(sha256(token), userId, expiresAt);
  res.cookie("nexora_session", token, {
    httpOnly: true,
    secure: isProduction,
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: "/"
  });
}

function requireAuth(req, res, next) {
  const token = req.cookies?.nexora_session;
  if (!token) return res.status(401).json({ error: "Please sign in first." });

  const session = db.prepare(`
    SELECT users.id, users.name, users.email
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `).get(sha256(token), Date.now());

  if (!session) return res.status(401).json({ error: "Session expired. Please sign in again." });
  req.user = session;
  next();
}

// Tiny cookie parser, avoiding another dependency.
app.use((req, res, next) => {
  req.cookies = {};
  const raw = req.headers.cookie || "";
  raw.split(";").forEach(part => {
    const index = part.indexOf("=");
    if (index > -1) {
      const key = part.slice(0, index).trim();
      const value = part.slice(index + 1).trim();
      try { req.cookies[key] = decodeURIComponent(value); } catch {}
    }
  });
  next();
});

app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    imageConfigured: Boolean(process.env.OPENAI_API_KEY),
    videoConfigured: Boolean(process.env.FAL_KEY)
  });
});

app.post("/api/auth/signup", authLimiter, async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");

    if (name.length < 2 || name.length > 50) return res.status(400).json({ error: "Name must be 2–50 characters." });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 160) return res.status(400).json({ error: "Enter a valid email address." });
    if (password.length < 8 || password.length > 100) return res.status(400).json({ error: "Password must be 8–100 characters." });

    const passwordHash = await bcrypt.hash(password, 12);
    const result = db.prepare("INSERT INTO users(name,email,password_hash) VALUES(?,?,?)")
      .run(name, email, passwordHash);

    createSession(res, result.lastInsertRowid);
    res.status(201).json({ user: { id: result.lastInsertRowid, name, email } });
  } catch (error) {
    if (String(error.code).includes("SQLITE_CONSTRAINT")) return res.status(409).json({ error: "An account with this email already exists." });
    console.error("Signup error:", error);
    res.status(500).json({ error: "Could not create account." });
  }
});

app.post("/api/auth/login", authLimiter, async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);

    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: "Email or password is incorrect." });
    }

    createSession(res, user.id);
    res.json({ user: { id: user.id, name: user.name, email: user.email } });
  } catch (error) {
    console.error("Login error:", error);
    res.status(500).json({ error: "Could not sign in." });
  }
});

app.post("/api/auth/logout", (req, res) => {
  const token = req.cookies?.nexora_session;
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
  res.clearCookie("nexora_session", { httpOnly: true, secure: isProduction, sameSite: "lax", path: "/" });
  res.json({ ok: true });
});

app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});

app.get("/api/history", requireAuth, (req, res) => {
  const rows = db.prepare(`
    SELECT id, type, prompt, status, file_url, error, created_at
    FROM generations WHERE user_id = ? ORDER BY id DESC LIMIT 60
  `).all(req.user.id);
  res.json(rows);
});

app.post("/api/generate/image", requireAuth, generationLimiter, async (req, res) => {
  try {
    if (!process.env.OPENAI_API_KEY) return res.status(503).json({ error: "Image API is not configured. Add OPENAI_API_KEY to .env and restart the server." });

    const prompt = String(req.body.prompt || "").trim();
    const size = String(req.body.size || "1024x1024");
    const quality = String(req.body.quality || "medium");

    if (prompt.length < 3 || prompt.length > 4000) return res.status(400).json({ error: "Prompt must be 3–4000 characters." });
    if (!["1024x1024", "1024x1536", "1536x1024"].includes(size)) return res.status(400).json({ error: "Invalid image size." });
    if (!["low", "medium", "high"].includes(quality)) return res.status(400).json({ error: "Invalid quality." });

    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const response = await openai.images.generate({
      model: "gpt-image-2.5-flare",
      prompt,
      size,
      quality,
      n: 1
    });

    const b64 = response.data?.[0]?.b64_json;
    if (!b64) throw new Error("The image provider returned no image.");

    const filename = `user-${req.user.id}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.png`;
    fs.writeFileSync(path.join(generatedDir, filename), Buffer.from(b64, "base64"));

    const fileUrl = `/generated/${filename}`;
    const insert = db.prepare(`
      INSERT INTO generations(user_id,type,prompt,status,file_url)
      VALUES(?,?,?,?,?)
    `).run(req.user.id, "image", prompt, "completed", fileUrl);

    res.json({ id: insert.lastInsertRowid, status: "completed", fileUrl });
  } catch (error) {
    console.error("Image generation error:", error);
    res.status(500).json({ error: error.message || "Image generation failed." });
  }
});

app.post("/api/generate/video", requireAuth, generationLimiter, async (req, res) => {
  try {
    if (!process.env.FAL_KEY) return res.status(503).json({ error: "Video API is not configured. Create a fal.ai key and add FAL_KEY to .env." });

    const prompt = String(req.body.prompt || "").trim();
    const duration = Number(req.body.duration || 5);
    const aspectRatio = String(req.body.aspectRatio || "16:9");

    if (prompt.length < 3 || prompt.length > 2000) return res.status(400).json({ error: "Prompt must be 3–2000 characters." });
    if (![5, 6, 10].includes(duration)) return res.status(400).json({ error: "Choose a supported duration: 5, 6 or 10 seconds." });
    if (!["16:9", "9:16", "1:1"].includes(aspectRatio)) return res.status(400).json({ error: "Invalid aspect ratio." });

    fal.config({ credentials: process.env.FAL_KEY });
    const model = process.env.FAL_VIDEO_MODEL || "minimax/h3-max/text-to-video";

    // fal runs video jobs through its queue. Keep the API key on this server.
    const submitted = await fal.queue.submit(model, {
      input: {
        prompt,
        duration,
        aspect_ratio: aspectRatio,
        prompt_expansion_mode: "balanced"
      }
    });

    const insert = db.prepare(`
      INSERT INTO generations(user_id,type,prompt,status,provider_request_id,provider_status_url,provider_response_url)
      VALUES(?,?,?,?,?,?,?)
    `).run(
      req.user.id, "video", prompt, "processing",
      submitted.request_id, submitted.status_url || null, submitted.response_url || null
    );

    res.status(202).json({
      id: insert.lastInsertRowid,
      status: "processing",
      requestId: submitted.request_id
    });
  } catch (error) {
    console.error("Video submission error:", error);
    res.status(500).json({ error: error.message || "Could not submit video job." });
  }
});

app.get("/api/generate/video/:id", requireAuth, async (req, res) => {
  try {
    const job = db.prepare(`
      SELECT * FROM generations WHERE id = ? AND user_id = ? AND type = 'video'
    `).get(Number(req.params.id), req.user.id);

    if (!job) return res.status(404).json({ error: "Video job not found." });
    if (job.status === "completed" || job.status === "failed") {
      return res.json({ id: job.id, status: job.status, fileUrl: job.file_url, error: job.error });
    }
    if (!process.env.FAL_KEY || !job.provider_request_id) return res.status(503).json({ error: "Video provider is not configured." });

    fal.config({ credentials: process.env.FAL_KEY });
    const model = process.env.FAL_VIDEO_MODEL || "minimax/h3-max/text-to-video";

    const status = await fal.queue.status(model, {
      requestId: job.provider_request_id,
      logs: false
    });

    if (status.status === "COMPLETED") {
      const result = await fal.queue.result(model, { requestId: job.provider_request_id });
      const videoUrl = result.data?.video?.url || result.data?.videos?.[0]?.url;

      if (!videoUrl) throw new Error("Video completed but provider returned no video URL.");

      db.prepare("UPDATE generations SET status='completed', file_url=? WHERE id=?")
        .run(videoUrl, job.id);

      return res.json({ id: job.id, status: "completed", fileUrl: videoUrl });
    }

    if (status.status === "FAILED") {
      db.prepare("UPDATE generations SET status='failed', error=? WHERE id=?")
        .run("Video provider reported a failed job.", job.id);
      return res.json({ id: job.id, status: "failed", error: "Video generation failed at the provider." });
    }

    res.json({ id: job.id, status: status.status === "IN_PROGRESS" ? "processing" : "queued" });
  } catch (error) {
    console.error("Video status error:", error);
    res.status(500).json({ error: error.message || "Could not check video status." });
  }
});

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: "Unexpected server error." });
});

app.listen(PORT, () => {
  console.log(`NEXORA AI Studio running at http://localhost:${PORT}`);
  console.log(`Image API: ${process.env.OPENAI_API_KEY ? "configured" : "not configured"}`);
  console.log(`Video API: ${process.env.FAL_KEY ? "configured" : "not configured"}`);
});
