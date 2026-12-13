import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomBytes, createHash } from 'node:crypto';
import 'dotenv/config';
import nodemailer from 'nodemailer';
import { generateRequestZip } from './zip-generator.js';
import { generateCoveringLetterDocx } from './word-generator.js';
import { db } from './database.js';

const app = express();
const port = Number(process.env.PORT || 3001);
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET must be set in production.');
}
const secret = process.env.JWT_SECRET || randomBytes(32).toString('hex');
const erdTrackingDepartments = db.prepare(`
  SELECT d.name
  FROM erd_tracking_departments etd
  JOIN departments d ON d.id = etd.department_id
  ORDER BY d.name
`).all().map((department) => department.name);
const erdTrackingDepartmentNamesSql = erdTrackingDepartments.map(() => '?').join(', ') || 'NULL';
const smtpConfigured = Boolean(process.env.SMTP_USER && process.env.SMTP_PASS);
const mailTransport = smtpConfigured
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port: Number(process.env.SMTP_PORT || 587),
      secure: Number(process.env.SMTP_PORT || 587) === 465,
      auth: {
        user: process.env.SMTP_USER,
        pass: String(process.env.SMTP_PASS || '').replace(/\s+/g, '')
      },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000
    })
  : null;

async function sendOtpEmail(email, otp, purpose) {
  if (!mailTransport) {
    throw new Error('SMTP email settings are not configured.');
  }
  const subject = purpose === 'register'
    ? 'Verify your Foreign Visits Portal account'
    : 'Reset your Foreign Visits Portal password';
  await mailTransport.sendMail({
    from: `"${process.env.SMTP_FROM_NAME || 'Foreign Visits Portal'}" <${process.env.SMTP_USER}>`,
    to: email,
    subject,
    text: `Your verification OTP is ${otp}. It expires in 10 minutes.`,
    html: `<p>Your verification OTP is:</p><h2 style="letter-spacing:4px">${otp}</h2><p>This code expires in 10 minutes.</p>`
  });
}
const MINISTERIAL_RANKS = {
  reviewer: 0,
  assistant_secretary: 1,
  senior_assistant_secretary: 2,
  additional_secretary: 3,
  secretary: 4,
  authorized_official: 4,
};

const ROLE_TITLES = {
  reviewer: { en: 'Subject Officer', si: 'විෂයභාර නිලධාරී' },
  assistant_secretary: { en: 'Assistant Secretary', si: 'සහකාර ලේකම්' },
  senior_assistant_secretary: { en: 'Senior Assistant Secretary', si: 'ජ්‍යෙෂ්ඨ සහකාර ලේකම්' },
  additional_secretary: { en: 'Additional Secretary', si: 'අතිරේක ලේකම්' },
  secretary: { en: 'Ministry Secretary', si: 'අමාත්‍යාංශ ලේකම්' },
  authorized_official: { en: 'Ministry Secretary / Authorized Officer', si: 'අමාත්‍යාංශ ලේකම් / බලයලත් නිලධාරී' },
  minister: { en: 'Hon. Minister', si: 'ගරු අමාත්‍යතුමා' },
  president: { en: 'President / Final Authority', si: 'ජනාධිපති / අවසන් තීරණ අධිකාරිය' },
};

const ROLE_TO_STATUS = {
  assistant_secretary: 'Pending Assistant Secretary Review',
  senior_assistant_secretary: 'Pending Senior Assistant Secretary Review',
  additional_secretary: 'Pending Additional Secretary Review',
  secretary: 'Pending Secretary Approval',
  authorized_official: 'Pending Secretary Approval',
  minister: 'Pending Minister Approval',
  president: 'Pending Presidential Approval',
};

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

function hasCompleteErdForm2(details) {
  const form = details?.erdForm2;
  const requiredFields = ['programTitle', 'programCode', 'programDuration', 'ministry', 'agency', 'nomineeName', 'emergencyContactName', 'academicQualificationsText'];
  return Boolean(form && requiredFields.every((field) => typeof form[field] === 'string' && form[field].trim()));
}

function authenticate(req, res, next) {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '') || req.query.token;
  try {
    req.user = jwt.verify(token, secret);
    next();
  } catch {
    res.status(401).json({ error: 'Please sign in to continue.' });
  }
}

function findDepartmentHeadId(departmentId, departmentName) {
  if (departmentId) {
    const dept = db.prepare('SELECT head_user_id FROM departments WHERE id = ?').get(departmentId);
    if (dept?.head_user_id) return dept.head_user_id;
    const user = db.prepare('SELECT id FROM users WHERE role = "department_head" AND department_id = ? LIMIT 1').get(departmentId);
    if (user?.id) return user.id;
  }
  if (departmentName && typeof departmentName === 'string') {
    const cleanName = departmentName.trim().toLowerCase();
    const dept = db.prepare('SELECT head_user_id FROM departments WHERE lower(name) = ? OR lower(name) LIKE ? LIMIT 1').get(cleanName, '%' + cleanName + '%');
    if (dept?.head_user_id) return dept.head_user_id;
    const user = db.prepare('SELECT id FROM users WHERE role = "department_head" AND (lower(department_name) = ? OR lower(department_name) LIKE ?) LIMIT 1').get(cleanName, '%' + cleanName + '%');
    if (user?.id) return user.id;
  }
  return null;
}

function sendNotification({ userIds = [], roleTarget = null, requestId = null, title, message, type = 'info' }) {
  const insert = db.prepare(`
    INSERT INTO notifications (user_id, role_target, request_id, title, message, type)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const uniqueUserIds = [...new Set(userIds.filter(Boolean))];
  if (uniqueUserIds.length > 0) {
    for (const uid of uniqueUserIds) {
      insert.run(uid, null, requestId, title, message, type);
    }
  } else if (roleTarget) {
    const users = db.prepare('SELECT id FROM users WHERE role = ?').all(roleTarget);
    if (users.length > 0) {
      for (const u of users) {
        insert.run(u.id, null, requestId, title, message, type);
      }
    } else {
      insert.run(null, roleTarget, requestId, title, message, type);
    }
  }
}

app.post('/api/auth/register/request-otp', async (req, res) => {
  const { name, email, password, salutation, departmentId } = req.body || {};
  if (!name?.trim() || !email?.trim() || !password?.trim()) {
    return res.status(400).json({ error: 'Full name, email, and password are required.' });
  }
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  if (!departmentId) {
    return res.status(400).json({ error: 'Please select the department or institution where you work.' });
  }
  const department = db.prepare('SELECT id, name FROM departments WHERE id = ?').get(Number(departmentId));
  if (!department) {
    return res.status(400).json({ error: 'The selected department is invalid.' });
  }
  const cleanEmail = email.trim().toLowerCase();
  const existing = db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(cleanEmail);
  if (existing) {
    return res.status(400).json({ error: 'An account with this email already exists. Please sign in.' });
  }
  const cleanSalutation = ['Mr.', 'Mrs.', 'Miss'].includes(salutation) ? salutation : '';
  const otp = String(Math.floor(100000 + Math.random() * 900000));
  const otpHash = createHash('sha256').update(otp).digest('hex');
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  db.prepare('UPDATE otp_verifications SET used_at = CURRENT_TIMESTAMP WHERE lower(email) = lower(?) AND purpose = ? AND used_at IS NULL').run(cleanEmail, 'register');
  const verification = db.prepare(`
    INSERT INTO otp_verifications (email, purpose, payload_json, otp_hash, expires_at)
    VALUES (?, 'register', ?, ?, ?)
  `).run(cleanEmail, JSON.stringify({
    name: name.trim(),
    passwordHash: bcrypt.hashSync(password, 10),
    salutation: cleanSalutation,
    departmentId: department.id,
    departmentName: department.name
  }), otpHash, expiresAt);

  try {
    await sendOtpEmail(cleanEmail, otp, 'register');
  } catch (err) {
    db.prepare('UPDATE otp_verifications SET used_at = CURRENT_TIMESTAMP WHERE id = ?').run(Number(verification.lastInsertRowid));
    return res.status(502).json({ error: err.message || 'Failed to send OTP email.' });
  }
  res.status(200).json({ success: true, verificationId: Number(verification.lastInsertRowid), expiresInMinutes: 10, message: 'OTP sent to your email.' });
});

app.post('/api/auth/register/verify-otp', (req, res) => {
  const verificationId = Number(req.body?.verificationId);
  const otp = String(req.body?.otp || '').trim();
  if (!verificationId || !/^\d{6}$/.test(otp)) return res.status(400).json({ error: 'Enter the 6-digit OTP.' });
  const verification = db.prepare('SELECT * FROM otp_verifications WHERE id = ?').get(verificationId);
  if (!verification) return res.status(404).json({ error: 'OTP verification not found.' });
  if (verification.used_at) return res.status(400).json({ error: 'This OTP has already been used.' });
  if (new Date(verification.expires_at).getTime() < Date.now()) return res.status(400).json({ error: 'OTP has expired. Please request a new one.' });
  if (createHash('sha256').update(otp).digest('hex') !== verification.otp_hash) return res.status(400).json({ error: 'Invalid OTP.' });

  let payload;
  try { payload = JSON.parse(verification.payload_json); } catch { return res.status(400).json({ error: 'Invalid registration data.' }); }
  const existing = db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(verification.email);
  if (existing) return res.status(400).json({ error: 'An account with this email already exists.' });

  const result = db.prepare('INSERT INTO users (name, email, role, password_hash, salutation, department_id, department_name) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    payload.name, verification.email, 'applicant', payload.passwordHash, payload.salutation, payload.departmentId, payload.departmentName
  );
  db.prepare('UPDATE otp_verifications SET used_at = CURRENT_TIMESTAMP WHERE id = ?').run(verificationId);
  const profile = {
    id: Number(result.lastInsertRowid),
    name: payload.name,
    email: verification.email,
    role: 'applicant',
    salutation: payload.salutation,
    department_id: payload.departmentId,
    department_name: payload.departmentName
  };
  res.status(201).json({ token: jwt.sign(profile, secret, { expiresIn: '8h' }), user: profile });
});

app.post('/api/auth/forgot-password', async (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!email) return res.status(400).json({ error: 'Please enter your official email.' });

  const user = db.prepare('SELECT id, email FROM users WHERE lower(email) = lower(?)').get(email);
  if (!user) {
    return res.status(404).json({ error: 'No account was found with this email.' });
  }

  db.prepare('UPDATE otp_verifications SET used_at = CURRENT_TIMESTAMP WHERE lower(email) = lower(?) AND purpose = ? AND used_at IS NULL').run(email, 'reset');
  const otp = String(Math.floor(100000 + Math.random() * 900000));
  const otpHash = createHash('sha256').update(otp).digest('hex');
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  const verification = db.prepare(`
    INSERT INTO otp_verifications (email, purpose, payload_json, otp_hash, expires_at)
    VALUES (?, 'reset', ?, ?, ?)
  `).run(email, JSON.stringify({ userId: user.id }), otpHash, expiresAt);

  try {
    await sendOtpEmail(email, otp, 'reset');
  } catch (err) {
    db.prepare('UPDATE otp_verifications SET used_at = CURRENT_TIMESTAMP WHERE id = ?').run(Number(verification.lastInsertRowid));
    return res.status(502).json({ error: err.message || 'Failed to send OTP email.' });
  }

  res.json({
    success: true,
    verificationId: Number(verification.lastInsertRowid),
    expiresInMinutes: 10,
    message: 'OTP sent to your email.'
  });
});

app.post('/api/auth/reset-password', (req, res) => {
  const verificationId = Number(req.body?.verificationId);
  const otp = String(req.body?.otp || '').trim();
  const password = String(req.body?.password || '');
  const confirmPassword = String(req.body?.confirmPassword || '');
  if (!verificationId || !/^\d{6}$/.test(otp)) return res.status(400).json({ error: 'Enter the 6-digit OTP.' });
  if (password.length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  if (password !== confirmPassword) return res.status(400).json({ error: 'Passwords do not match.' });

  const verification = db.prepare('SELECT * FROM otp_verifications WHERE id = ? AND purpose = ?').get(verificationId, 'reset');
  if (!verification) return res.status(404).json({ error: 'OTP verification not found.' });
  if (verification.used_at) return res.status(400).json({ error: 'This OTP has already been used.' });
  if (new Date(verification.expires_at).getTime() < Date.now()) return res.status(400).json({ error: 'OTP has expired. Please request a new one.' });
  if (createHash('sha256').update(otp).digest('hex') !== verification.otp_hash) return res.status(400).json({ error: 'Invalid OTP.' });
  let payload;
  try { payload = JSON.parse(verification.payload_json); } catch { return res.status(400).json({ error: 'Invalid reset data.' }); }

  try {
    db.exec('BEGIN');
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(password, 10), payload.userId);
    db.prepare('UPDATE otp_verifications SET used_at = CURRENT_TIMESTAMP WHERE id = ?').run(verificationId);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: 'Failed to reset password.' });
  }

  res.json({ success: true, message: 'Password reset successfully.' });
});

app.get('/api/demo-accounts', (_req, res) => {
  if (process.env.NODE_ENV === 'production') return res.json([]);
  const accounts = db.prepare(`
    SELECT u.id, u.email, u.role, da.display_label
    FROM demo_accounts da
    JOIN users u ON u.id = da.user_id
    ORDER BY da.sort_order, da.display_label
  `).all();
  res.json(accounts);
});

app.post('/api/auth/demo-login', (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(404).json({ error: 'Demo access is unavailable.' });
  }
  const accountId = Number(req.body?.accountId);
  const user = db.prepare(`
    SELECT u.id, u.name, u.email, u.role, u.department_id, u.department_name,
      u.designation, u.phone, u.signature, u.salutation
    FROM demo_accounts da
    JOIN users u ON u.id = da.user_id
    WHERE da.user_id = ?
  `).get(accountId);
  if (!user) return res.status(404).json({ error: 'Demo account not found. Run npm run seed:demo first.' });
  const profile = { ...user, salutation: user.salutation || '' };
  res.json({ token: jwt.sign(profile, secret, { expiresIn: '8h' }), user: profile });
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: 'Please provide both your official email and password.' });
  }
  const user = db.prepare('SELECT id, name, email, role, password_hash, department_id, department_name, designation, phone, signature, salutation FROM users WHERE lower(email) = lower(?)').get(email.trim());
  if (!user || !bcrypt.compareSync(password || '', user.password_hash)) {
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }
  const profile = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    salutation: user.salutation || '',
    department_id: user.department_id || null,
    department_name: user.department_name || null,
    designation: user.designation || null,
    phone: user.phone || null,
    signature: user.signature || null,
  };
  res.json({ token: jwt.sign(profile, secret, { expiresIn: '8h' }), user: profile });
});

app.get('/api/nominations/departments', authenticate, (req, res) => {
  if (req.user.role !== 'supervisor') {
    return res.status(403).json({ error: 'Only supervisors can distribute nomination calls.' });
  }
  const departmentRows = db.prepare(`
    SELECT d.id, d.name
    FROM departments d
    WHERE d.name IN (${erdTrackingDepartmentNamesSql})
      AND EXISTS (
        SELECT 1 FROM supervisor_departments sd
        WHERE sd.supervisor_id = ? AND sd.department_id = d.id
      )
    ORDER BY d.name
  `).all(...erdTrackingDepartments, req.user.id);
  res.json(departmentRows);
});

app.get('/api/nominations', authenticate, (req, res) => {
  if (!['admin', 'erd', 'supervisor', 'department_head'].includes(req.user.role)) {
    return res.status(403).json({ error: 'You are not authorized to view training nominations.' });
  }
  const opportunities = req.user.role === 'department_head'
    ? db.prepare(`
      SELECT o.*, nd.sent_at AS department_received_at
      FROM nomination_opportunities o
      JOIN nomination_dispatches nd ON nd.opportunity_id = o.id
      WHERE nd.department_id = ?
      ORDER BY o.deadline, o.id DESC
    `).all(req.user.department_id || 0)
    : req.user.role === 'supervisor'
      ? db.prepare(`
        SELECT DISTINCT o.*
        FROM nomination_opportunities o
        LEFT JOIN nomination_dispatches nd ON nd.opportunity_id = o.id
        LEFT JOIN supervisor_departments sd ON sd.department_id = nd.department_id AND sd.supervisor_id = ?
        WHERE o.status = 'published_to_supervision' OR sd.supervisor_id = ?
        ORDER BY o.deadline, o.id DESC
      `).all(req.user.id, req.user.id)
      : db.prepare('SELECT * FROM nomination_opportunities ORDER BY deadline, id DESC').all();

  const dispatchQuery = req.user.role === 'department_head'
    ? db.prepare(`
      SELECT nd.*, d.name AS department_name, u.name AS sent_by_name
      FROM nomination_dispatches nd
      JOIN departments d ON d.id = nd.department_id
      JOIN users u ON u.id = nd.sent_by
      WHERE nd.opportunity_id = ? AND nd.department_id = ?
    `)
    : req.user.role === 'supervisor'
      ? db.prepare(`
        SELECT nd.*, d.name AS department_name, u.name AS sent_by_name
        FROM nomination_dispatches nd
        JOIN departments d ON d.id = nd.department_id
        JOIN users u ON u.id = nd.sent_by
        JOIN supervisor_departments sd ON sd.department_id = nd.department_id
        WHERE nd.opportunity_id = ? AND sd.supervisor_id = ?
      `)
      : db.prepare(`
        SELECT nd.*, d.name AS department_name, u.name AS sent_by_name
        FROM nomination_dispatches nd
        JOIN departments d ON d.id = nd.department_id
        JOIN users u ON u.id = nd.sent_by
        WHERE nd.opportunity_id = ?
      `);

  const submissionQuery = req.user.role === 'department_head'
    ? db.prepare(`
      SELECT ns.*, d.name AS department_name, u.name AS submitted_by_name
      FROM nomination_submissions ns
      JOIN departments d ON d.id = ns.department_id
      JOIN users u ON u.id = ns.submitted_by
      WHERE ns.opportunity_id = ? AND ns.department_id = ?
      ORDER BY ns.created_at DESC
    `)
    : req.user.role === 'supervisor'
      ? db.prepare(`
        SELECT ns.*, d.name AS department_name, u.name AS submitted_by_name
        FROM nomination_submissions ns
        JOIN departments d ON d.id = ns.department_id
        JOIN users u ON u.id = ns.submitted_by
        JOIN supervisor_departments sd ON sd.department_id = ns.department_id
        WHERE ns.opportunity_id = ? AND sd.supervisor_id = ?
          AND d.name IN (${erdTrackingDepartmentNamesSql})
        ORDER BY ns.created_at DESC
      `)
      : db.prepare(`
        SELECT ns.*, d.name AS department_name, u.name AS submitted_by_name
        FROM nomination_submissions ns
        JOIN departments d ON d.id = ns.department_id
        JOIN users u ON u.id = ns.submitted_by
        WHERE ns.opportunity_id = ? AND d.name IN (${erdTrackingDepartmentNamesSql})
        ORDER BY ns.created_at DESC
      `);

  res.json(opportunities.map((opportunity) => {
    const dispatches = req.user.role === 'department_head'
      ? dispatchQuery.all(opportunity.id, req.user.department_id || 0)
      : req.user.role === 'supervisor'
        ? dispatchQuery.all(opportunity.id, req.user.id)
        : dispatchQuery.all(opportunity.id);
    const submissions = req.user.role === 'department_head'
      ? submissionQuery.all(opportunity.id, req.user.department_id || 0)
      : req.user.role === 'supervisor'
        ? submissionQuery.all(opportunity.id, req.user.id, ...erdTrackingDepartments)
        : submissionQuery.all(opportunity.id, ...erdTrackingDepartments);
    return {
      ...opportunity,
      dispatches,
      submissions: submissions.map((submission) => ({
        ...submission,
        form: JSON.parse(submission.form_json || '{}')
      }))
    };
  }));
});

app.post('/api/nominations', authenticate, (req, res) => {
  if (req.user.role !== 'erd') {
    return res.status(403).json({ error: 'Only ERD staff can publish nomination calls to supervision.' });
  }
  const title = String(req.body?.title || '').trim();
  const programCode = String(req.body?.programCode || '').trim();
  const description = String(req.body?.description || '').trim();
  const deadline = String(req.body?.deadline || '').trim();
  if (!title || !programCode || !description || !/^\d{4}-\d{2}-\d{2}$/.test(deadline)) {
    return res.status(400).json({ error: 'Programme title, ERD code, instructions, and a valid deadline are required.' });
  }
  if (deadline < new Date().toISOString().slice(0, 10)) {
    return res.status(400).json({ error: 'The nomination deadline must be today or a future date.' });
  }
  const result = db.prepare(`
    INSERT INTO nomination_opportunities (title, program_code, description, deadline, created_by)
    VALUES (?, ?, ?, ?, ?)
  `).run(title, programCode, description, deadline, req.user.id);
  sendNotification({
    roleTarget: 'supervisor',
    title: 'New ERD nomination call',
    message: `${title} is ready for distribution to assigned departments.`,
    type: 'nomination_opportunity'
  });
  res.status(201).json({ success: true, id: Number(result.lastInsertRowid) });
});

app.post('/api/nominations/:id/distribute', authenticate, (req, res) => {
  if (req.user.role !== 'supervisor') {
    return res.status(403).json({ error: 'Only supervisors can distribute nomination calls.' });
  }
  const opportunityId = Number(req.params.id);
  const opportunity = db.prepare('SELECT id, title, deadline FROM nomination_opportunities WHERE id = ?').get(opportunityId);
  if (!opportunity) return res.status(404).json({ error: 'Nomination call not found.' });
  if (opportunity.deadline < new Date().toISOString().slice(0, 10)) {
    return res.status(400).json({ error: 'This nomination call is past its deadline.' });
  }
  const requestedIds = Array.isArray(req.body?.departmentIds)
    ? [...new Set(req.body.departmentIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  if (!requestedIds.length) return res.status(400).json({ error: 'Select at least one department.' });
  const placeholders = requestedIds.map(() => '?').join(',');
  const departments = db.prepare(`
    SELECT d.id, d.name, d.head_user_id
    FROM departments d
    ${req.user.role === 'supervisor' ? 'JOIN supervisor_departments sd ON sd.department_id = d.id AND sd.supervisor_id = ?' : ''}
    WHERE d.id IN (${placeholders}) AND d.name IN (${erdTrackingDepartmentNamesSql})
  `).all(
    ...(req.user.role === 'supervisor' ? [req.user.id] : []),
    ...requestedIds,
    ...erdTrackingDepartments
  );
  if (departments.length !== requestedIds.length) {
    return res.status(403).json({ error: 'One or more departments are outside your assigned nomination scope.' });
  }

  const send = db.prepare(`
    INSERT INTO nomination_dispatches (opportunity_id, department_id, sent_by)
    VALUES (?, ?, ?)
    ON CONFLICT(opportunity_id, department_id) DO NOTHING
  `);
  departments.forEach((department) => {
    send.run(opportunityId, department.id, req.user.id);
    if (department.head_user_id) {
      sendNotification({
        userIds: [department.head_user_id],
        title: 'ERD nomination call received',
        message: `${opportunity.title} is open for nominations until ${opportunity.deadline}.`,
        type: 'nomination_opportunity'
      });
    }
  });
  res.json({ success: true, departmentsSent: departments.length });
});

app.post('/api/nominations/:id/submissions', authenticate, (req, res) => {
  if (req.user.role !== 'department_head' || !req.user.department_id) {
    return res.status(403).json({ error: 'Only a department head can submit nominations for their department.' });
  }
  const opportunityId = Number(req.params.id);
  const opportunity = db.prepare(`
    SELECT o.id, o.title, o.program_code, o.deadline
    FROM nomination_opportunities o
    JOIN nomination_dispatches nd ON nd.opportunity_id = o.id
    WHERE o.id = ? AND nd.department_id = ?
  `).get(opportunityId, req.user.department_id);
  if (!opportunity) return res.status(404).json({ error: 'This nomination call was not sent to your department.' });
  if (opportunity.deadline < new Date().toISOString().slice(0, 10)) {
    return res.status(400).json({ error: 'The nomination deadline has passed.' });
  }
  const form = req.body?.form || {};
  const nomineeName = String(form.nomineeName || '').trim();
  const requiredFields = ['nomineeNIC', 'nomineeEmail', 'nomineePhone', 'nomineeDesignation', 'nomineeService', 'emergencyContactName', 'academicQualificationsText'];
  if (!nomineeName || requiredFields.some((field) => !String(form[field] || '').trim())) {
    return res.status(400).json({ error: 'Complete all required nominee and ERD Form 2 details before submitting.' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(form.nomineeEmail))) {
    return res.status(400).json({ error: 'Enter a valid nominee email address.' });
  }
  const formData = {
    erdForm2: {
      ...form,
      programTitle: opportunity.title,
      programCode: opportunity.program_code
    },
    documents: req.body?.documents || {}
  };
  const result = db.prepare(`
    INSERT INTO nomination_submissions (opportunity_id, department_id, submitted_by, nominee_name, form_json)
    VALUES (?, ?, ?, ?, ?)
  `).run(opportunityId, req.user.department_id, req.user.id, nomineeName, JSON.stringify(formData));
  sendNotification({
    roleTarget: 'erd',
    title: 'Department nomination submitted',
    message: `${nomineeName} was nominated by ${req.user.department_name || 'a department'} for ${opportunity.title}.`,
    type: 'nomination_submitted'
  });
  res.status(201).json({ success: true, id: Number(result.lastInsertRowid) });
});

// =========================================================================
// USER PROFILE MANAGEMENT (VIEW & UPDATE)
// =========================================================================
app.get('/api/profile', authenticate, (req, res) => {
  const user = db.prepare('SELECT id, name, email, role, department_id, department_name, designation, phone, signature, salutation FROM users WHERE id = ?').get(req.user.id);
  if (!user) return res.status(404).json({ error: 'User profile not found.' });
  res.json(user);
});

app.put('/api/profile', authenticate, (req, res) => {
  const { name, email, designation, department_name, phone, signature, salutation, currentPassword, newPassword } = req.body || {};
  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Name cannot be empty.' });
  }
  const cleanEmail = email ? email.trim().toLowerCase() : req.user.email;
  const existing = db.prepare('SELECT id FROM users WHERE lower(email) = ? AND id != ?').get(cleanEmail, req.user.id);
  if (existing) {
    return res.status(400).json({ error: 'A user with this email address already exists.' });
  }

  const cleanSalutation = ['Mr.', 'Mrs.', 'Miss'].includes(salutation) ? salutation : (req.user.salutation || '');

  let passwordHash = null;
  if (newPassword && newPassword.trim()) {
    if (!currentPassword) {
      return res.status(400).json({ error: 'Please enter your current password to change password.' });
    }
    const currentRecord = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
    if (!currentRecord || !bcrypt.compareSync(currentPassword, currentRecord.password_hash)) {
      return res.status(400).json({ error: 'Current password does not match.' });
    }
    if (newPassword.trim().length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters long.' });
    }
    passwordHash = bcrypt.hashSync(newPassword.trim(), 10);
  }

  if (passwordHash) {
    db.prepare(`
      UPDATE users 
      SET name = ?, email = ?, designation = ?, department_name = ?, phone = ?, signature = ?, salutation = ?, password_hash = ?
      WHERE id = ?
    `).run(name.trim(), cleanEmail, designation?.trim() || null, department_name?.trim() || null, phone?.trim() || null, signature || null, cleanSalutation, passwordHash, req.user.id);
  } else {
    db.prepare(`
      UPDATE users 
      SET name = ?, email = ?, designation = ?, department_name = ?, phone = ?, signature = ?, salutation = ?
      WHERE id = ?
    `).run(name.trim(), cleanEmail, designation?.trim() || null, department_name?.trim() || null, phone?.trim() || null, signature || null, cleanSalutation, req.user.id);
  }

  const updated = db.prepare('SELECT id, name, email, role, department_id, department_name, designation, phone, signature, salutation FROM users WHERE id = ?').get(req.user.id);
  const token = jwt.sign(updated, secret, { expiresIn: '8h' });
  res.json({ success: true, user: updated, token });
});

app.get('/api/requests', authenticate, (req, res) => {
  let rows;
  if (req.user.role === 'erd') {
    rows = db.prepare(`
      SELECT r.*, u.name AS applicant_name, u.email AS applicant_email, u.salutation AS applicant_salutation,
        CASE WHEN rv.viewed_at IS NOT NULL THEN 1 ELSE 0 END AS is_viewed
      FROM requests r
      JOIN users u ON u.id = r.applicant_id
      LEFT JOIN departments d ON d.id = r.department_id
      LEFT JOIN request_views rv ON rv.request_id = r.id AND rv.user_id = ?
      WHERE COALESCE(d.name, r.department_name) IN (${erdTrackingDepartmentNamesSql})
      ORDER BY r.created_at DESC, r.id DESC
    `).all(req.user.id, ...erdTrackingDepartments);
  } else if (req.user.role === 'supervisor') {
    rows = db.prepare(`
      SELECT r.*, u.name AS applicant_name, u.email AS applicant_email, u.salutation AS applicant_salutation,
        CASE WHEN rv.viewed_at IS NOT NULL THEN 1 ELSE 0 END AS is_viewed
      FROM requests r
      JOIN users u ON u.id = r.applicant_id
      LEFT JOIN supervisor_departments sd ON sd.department_id = r.department_id AND sd.supervisor_id = ?
      LEFT JOIN departments d ON d.id = r.department_id
      LEFT JOIN request_views rv ON rv.request_id = r.id AND rv.user_id = ?
      WHERE r.applicant_id = ? OR (sd.supervisor_id = ? AND COALESCE(d.name, r.department_name) IN (${erdTrackingDepartmentNamesSql}))
      ORDER BY r.created_at DESC, r.id DESC
    `).all(req.user.id, req.user.id, req.user.id, req.user.id, ...erdTrackingDepartments);
  } else if (req.user.role === 'department_head') {
    rows = db.prepare(`
      SELECT r.*, u.name AS applicant_name, u.email AS applicant_email, u.salutation AS applicant_salutation,
        CASE WHEN rv.viewed_at IS NOT NULL THEN 1 ELSE 0 END AS is_viewed
      FROM requests r
      JOIN users u ON u.id = r.applicant_id
      LEFT JOIN request_views rv ON rv.request_id = r.id AND rv.user_id = ?
      WHERE (r.department_id = ? OR r.department_head_id = ? OR r.applicant_id = ? OR r.department_name = ?)
      ORDER BY r.created_at DESC, r.id DESC
    `).all(req.user.id, req.user.department_id || 0, req.user.id, req.user.id, req.user.department_name || '');
  } else {
    rows = db.prepare(`
      SELECT r.*, u.name AS applicant_name, u.email AS applicant_email, u.salutation AS applicant_salutation,
        CASE WHEN rv.viewed_at IS NOT NULL THEN 1 ELSE 0 END AS is_viewed
      FROM requests r
      JOIN users u ON u.id = r.applicant_id
      LEFT JOIN request_views rv ON rv.request_id = r.id AND rv.user_id = ?
      WHERE (? <> 'applicant' OR r.applicant_id = ?)
      ORDER BY r.created_at DESC, r.id DESC
    `).all(req.user.id, req.user.role, req.user.id);
  }
  const approvalQuery = db.prepare(`SELECT a.*, u.name AS approver_name, u.role AS approver_role FROM approvals a JOIN users u ON u.id = a.user_id WHERE a.request_id = ? ORDER BY a.id`);
  res.json(rows.map((row) => {
    const details = JSON.parse(row.details_json || '{}');
    return {
      ...row,
      applicant_name: details.fullName?.trim() || row.applicant_name,
      is_viewed: Boolean(row.is_viewed),
      details,
      approvals: approvalQuery.all(row.id),
    };
  }));
});

app.get('/api/requests/:id', authenticate, (req, res) => {
  const requestId = Number(req.params.id);
  let row;
  if (req.user.role === 'erd') {
    row = db.prepare(`
      SELECT r.*, u.name AS applicant_name, u.email AS applicant_email, u.salutation AS applicant_salutation,
        CASE WHEN rv.viewed_at IS NOT NULL THEN 1 ELSE 0 END AS is_viewed
      FROM requests r
      JOIN users u ON u.id = r.applicant_id
      LEFT JOIN departments d ON d.id = r.department_id
      LEFT JOIN request_views rv ON rv.request_id = r.id AND rv.user_id = ?
      WHERE r.id = ? AND COALESCE(d.name, r.department_name) IN (${erdTrackingDepartmentNamesSql})
    `).get(req.user.id, requestId, ...erdTrackingDepartments);
  } else if (req.user.role === 'supervisor') {
    row = db.prepare(`
      SELECT r.*, u.name AS applicant_name, u.email AS applicant_email, u.salutation AS applicant_salutation,
        CASE WHEN rv.viewed_at IS NOT NULL THEN 1 ELSE 0 END AS is_viewed
      FROM requests r
      JOIN users u ON u.id = r.applicant_id
      LEFT JOIN supervisor_departments sd ON sd.department_id = r.department_id AND sd.supervisor_id = ?
      LEFT JOIN departments d ON d.id = r.department_id
      LEFT JOIN request_views rv ON rv.request_id = r.id AND rv.user_id = ?
      WHERE r.id = ? AND (r.applicant_id = ? OR (sd.supervisor_id = ? AND COALESCE(d.name, r.department_name) IN (${erdTrackingDepartmentNamesSql})))
    `).get(req.user.id, req.user.id, requestId, req.user.id, req.user.id, ...erdTrackingDepartments);
  } else if (req.user.role === 'department_head') {
    row = db.prepare(`
      SELECT r.*, u.name AS applicant_name, u.email AS applicant_email, u.salutation AS applicant_salutation,
        CASE WHEN rv.viewed_at IS NOT NULL THEN 1 ELSE 0 END AS is_viewed
      FROM requests r
      JOIN users u ON u.id = r.applicant_id
      LEFT JOIN request_views rv ON rv.request_id = r.id AND rv.user_id = ?
      WHERE r.id = ? AND (r.department_id = ? OR r.department_head_id = ? OR r.applicant_id = ? OR r.department_name = ?)
    `).get(req.user.id, requestId, req.user.department_id || 0, req.user.id, req.user.id, req.user.department_name || '');
  } else {
    row = db.prepare(`
      SELECT r.*, u.name AS applicant_name, u.email AS applicant_email, u.salutation AS applicant_salutation,
        CASE WHEN rv.viewed_at IS NOT NULL THEN 1 ELSE 0 END AS is_viewed
      FROM requests r
      JOIN users u ON u.id = r.applicant_id
      LEFT JOIN request_views rv ON rv.request_id = r.id AND rv.user_id = ?
      WHERE r.id = ? AND (? <> 'applicant' OR r.applicant_id = ?)
    `).get(req.user.id, requestId, req.user.role, req.user.id);
  }
  if (!row) return res.status(404).json({ error: 'Request not found.' });

  const approvalQuery = db.prepare(`SELECT a.*, u.name AS approver_name, u.role AS approver_role FROM approvals a JOIN users u ON u.id = a.user_id WHERE a.request_id = ? ORDER BY a.id`);
  const details = JSON.parse(row.details_json || '{}');
  res.json({
    ...row,
    applicant_name: details.fullName?.trim() || row.applicant_name,
    is_viewed: Boolean(row.is_viewed),
    details,
    approvals: approvalQuery.all(row.id),
  });
});

app.post('/api/requests/:id/view', authenticate, (req, res) => {
  const requestId = Number(req.params.id);
  db.prepare(`
    INSERT INTO request_views (user_id, request_id, viewed_at)
    VALUES (?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(user_id, request_id) DO UPDATE SET viewed_at = CURRENT_TIMESTAMP
  `).run(req.user.id, requestId);

  db.prepare(`
    UPDATE notifications SET is_read = 1
    WHERE request_id = ? AND (user_id = ? OR (user_id IS NULL AND role_target = ?))
  `).run(requestId, req.user.id, req.user.role);

  res.json({ success: true, is_viewed: true });
});

app.post('/api/requests', authenticate, (req, res) => {
  if (req.user.role === 'erd') {
    return res.status(403).json({ error: 'ERD accounts can view and track applications but cannot submit them.' });
  }
  const { destination, purpose, startDate, endDate, leaveType, details } = req.body || {};
  const signature = req.body.signature || req.body.signatureDataUrl;
  if (![destination, purpose, startDate, endDate, leaveType, signature].every((value) => typeof value === 'string' && value.trim())) {
    return res.status(400).json({ error: 'Complete all fields and add your signature.' });
  }
  const isOfficial = leaveType === 'Official duty';
  const requiredDetails = isOfficial
    ? ['fullName', 'nic', 'dateOfBirth', 'designation', 'service', 'department', 'ministry', 'firstAppointmentDate', 'leaveCategory', 'leaveBalance', 'abroadAddress', 'abroadPhone', 'airfareFunding', 'maintenanceFunding', 'dutyCoverName', 'dutyCoverDesignation']
    : ['fullName', 'designation', 'service', 'department', 'firstAppointmentDate', 'abroadAddress'];
  if (!details || typeof details !== 'object' || Array.isArray(details) || requiredDetails.some((field) => typeof details[field] !== 'string' || !details[field].trim())) {
    return res.status(400).json({
      error: isOfficial
        ? 'Complete all required fields in General 126 and Appendix 16.'
        : 'Complete all required fields in General 126.'
    });
  }
  if (details.erdNomination && !hasCompleteErdForm2(details)) {
    return res.status(400).json({ error: 'Complete the required ERD Form 2 nominee and programme fields.' });
  }
  if (details.studyLeaveAgreementRequired && (!details.documents?.appendix8 || !details.documents?.appendix15)) {
    return res.status(400).json({ error: 'Appendix 8 and Appendix 15 are required for full-pay study leave.' });
  }
  if (endDate < startDate) return res.status(400).json({ error: 'End date must be on or after the start date.' });
  const deptName = details.department?.trim() || '';
  let dept = null;
  if (req.body.departmentId) {
    dept = db.prepare('SELECT * FROM departments WHERE id = ?').get(req.body.departmentId);
  }
  if (!dept && deptName) {
    dept = db.prepare('SELECT * FROM departments WHERE name = ? OR name LIKE ? LIMIT 1').get(deptName, `%${deptName}%`);
  }

  const departmentId = dept?.id || null;
  const departmentName = dept?.name || deptName;
  const departmentHeadId = dept?.head_user_id || null;

  // Correct Flow Step 1: Submits directly to Department Head!
  const initialStatus = 'Pending Department Head Approval';

  const userSalutation = req.user.salutation || '';
  const detailsSalutation = ['Mr.', 'Mrs.', 'Miss'].includes(details.salutation) ? details.salutation : userSalutation;

  const updatedDetails = {
    ...details,
    salutation: detailsSalutation,
    forwardedDepartment: dept ? {
      id: dept.id,
      name: dept.name,
      headName: dept.head_name,
      headEmail: dept.head_email,
      headDesignation: dept.head_designation
    } : null
  };

  const result = db.prepare(`INSERT INTO requests (applicant_id, destination, purpose, start_date, end_date, leave_type, signature, details_json, status, department_id, department_name, department_head_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      req.user.id,
      destination.trim(),
      purpose.trim(),
      startDate,
      endDate,
      leaveType,
      signature,
      JSON.stringify(updatedDetails),
      initialStatus,
      departmentId,
      departmentName,
      departmentHeadId
    );
  const newRequestId = Number(result.lastInsertRowid);

  // Automatically mark as viewed by applicant who created it
  db.prepare(`INSERT INTO request_views (user_id, request_id, viewed_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(user_id, request_id) DO NOTHING`).run(req.user.id, newRequestId);

  // Send notifications strictly between the applicant and their specific Department Head
  const applicantName = details.fullName?.trim() || req.user.name;
  const targetDeptHeadId = departmentHeadId || findDepartmentHeadId(departmentId, departmentName);

  if (targetDeptHeadId) {
    sendNotification({
      userIds: [targetDeptHeadId],
      requestId: newRequestId,
      title: 'New Leave Application For Institutional Endorsement',
      message: `${applicantName} from your department submitted a ${leaveType} application (FV-${String(newRequestId).padStart(4, '0')}) for your institutional review & endorsement (Est. Code XV 10:1).`,
      type: 'action_required'
    });
  }

  // Notify Applicant
  sendNotification({
    userIds: [req.user.id],
    requestId: newRequestId,
    title: 'Application Submitted Successfully',
    message: `Your application FV-${String(newRequestId).padStart(4, '0')} was submitted to your Head of Department (${departmentName}) for endorsement.`,
    type: 'application_submitted'
  });

  res.status(201).json({ id: newRequestId, status: initialStatus });
});

// Subject Officer assessment and Note Sheet submission endpoint (Step 3: assesses, signs, and forwards to Secretariat Official)
app.post('/api/requests/:id/officer-assessment', authenticate, (req, res) => {
  const isReviewer = req.user.role === 'reviewer' || req.user.role === 'admin';
  if (!isReviewer) return res.status(403).json({ error: 'Only subject officers / reviewers can submit officer assessments.' });

  const requestId = Number(req.params.id);
  const request = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
  if (!request) return res.status(404).json({ error: 'Request not found.' });
  const existingDetails = JSON.parse(request.details_json || '{}');

  const { officerAssessment, noteSheet, officerRemarks, signature, targetRole, targetAuthority } = req.body || {};
  if (!officerAssessment) {
    return res.status(400).json({ error: 'Officer assessment details are required.' });
  }

  if (!signature || typeof signature !== 'string' || !signature.trim()) {
    return res.status(400).json({ error: 'Please draw and add your digital signature as Subject Officer.' });
  }

  const target = targetRole || targetAuthority || 'assistant_secretary';
  let nextStatus = 'Pending Assistant Secretary Review';
  let finalDecision = 'forward_assistant_secretary';

  if (target === 'assistant_secretary') {
    nextStatus = 'Pending Assistant Secretary Review';
    finalDecision = 'forward_assistant_secretary';
  } else if (target === 'senior_assistant_secretary') {
    nextStatus = 'Pending Senior Assistant Secretary Review';
    finalDecision = 'forward_senior_assistant_secretary';
  } else if (target === 'additional_secretary') {
    nextStatus = 'Pending Additional Secretary Review';
    finalDecision = 'forward_additional_secretary';
  } else if (target === 'secretary' || target === 'authorized_official') {
    nextStatus = 'Pending Secretary Approval';
    finalDecision = 'forward_secretary';
  } else if (target === 'minister') {
    nextStatus = 'Pending Minister Approval';
    finalDecision = 'forward_minister';
  } else if (target === 'president') {
    nextStatus = 'Pending Presidential Approval';
    finalDecision = 'forward_president';
  }

  const initialClearance = {
    role: 'reviewer',
    title: 'Subject Officer',
    titleSi: 'විෂයභාර නිලධාරී',
    userName: req.user.name,
    userEmail: req.user.email,
    userDesignation: req.user.designation || 'Subject Officer (Leave & Establishments)',
    signature,
    remarks: officerRemarks || '',
    forwardedTo: target,
    forwardedToTitle: ROLE_TITLES[target]?.en || target,
    decision: 'forward',
    timestamp: new Date().toISOString(),
    date: new Date().toISOString().slice(0, 10),
  };

  const updatedDetails = {
    ...existingDetails,
    officerAssessment,
    noteSheet: noteSheet || existingDetails.noteSheet || null,
    officerRemarks: officerRemarks || existingDetails.officerRemarks || '',
    officerSignature: signature,
    officerCompleted: true,
    officerCompletedAt: new Date().toISOString(),
    officerCompletedBy: {
      id: req.user.id,
      name: req.user.name,
      role: req.user.role,
    },
    secretariatClearances: [initialClearance]
  };

  try {
    db.exec('BEGIN');
    db.prepare(`
      UPDATE requests
      SET details_json = ?, status = ?
      WHERE id = ?
    `).run(
      JSON.stringify(updatedDetails),
      nextStatus,
      requestId
    );

    const noteText = officerRemarks || `Subject Officer signed and completed leave entitlement assessment & Note Sheet. Forwarded to ${ROLE_TITLES[target]?.en || target}.`;

    db.prepare('INSERT INTO approvals (request_id, user_id, decision, note) VALUES (?, ?, ?, ?)').run(
      requestId,
      req.user.id,
      finalDecision,
      String(noteText).slice(0, 500)
    );

    // Notify target official (Assistant Secretary / Senior Asst / Addl Sec / Secretary)
    sendNotification({
      roleTarget: target,
      requestId,
      title: 'Action Required: Foreign Leave Clearance',
      message: `Leave application FV-${String(requestId).padStart(4, '0')} has been assessed & signed by Subject Officer ${req.user.name} and submitted for your review.`,
      type: 'action_required'
    });

    // Notify Applicant
    sendNotification({
      userIds: [request.applicant_id],
      requestId,
      title: 'Officer Assessment Completed & Forwarded',
      message: `Subject Officer has processed & signed your leave application FV-${String(requestId).padStart(4, '0')} and forwarded it to ${ROLE_TITLES[target]?.en || target} (${nextStatus}).`,
      type: 'info'
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  res.json({ success: true, status: nextStatus, details: updatedDetails });
});

// Ministry Secretariat multi-level hierarchical clearance (Assistant Sec -> Senior Asst Sec -> Addl Sec -> Secretary)
app.post('/api/requests/:id/secretariat-clearance', authenticate, (req, res) => {
  const allowedRoles = ['assistant_secretary', 'senior_assistant_secretary', 'additional_secretary', 'secretary', 'authorized_official', 'admin'];
  if (!allowedRoles.includes(req.user.role)) {
    return res.status(403).json({ error: 'Only Ministry Secretariat officers or Administrators can perform this clearance.' });
  }

  const requestId = Number(req.params.id);
  const request = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
  if (!request) return res.status(404).json({ error: 'Request not found.' });
  const existingDetails = JSON.parse(request.details_json || '{}');

  const { signature, note = '', decision = 'forward', targetRole } = req.body || {};
  const role = req.user.role;
  let nextStatus;
  let finalDecision;
  let clearanceRecord;

  if (decision === 'return') {
    nextStatus = 'Returned';
    finalDecision = 'return';
    clearanceRecord = {
      role,
      title: ROLE_TITLES[role]?.en || role,
      titleSi: ROLE_TITLES[role]?.si || '',
      userName: req.user.name,
      userEmail: req.user.email,
      userDesignation: req.user.designation || ROLE_TITLES[role]?.en || role,
      signature: signature || null,
      remarks: note || 'Returned for revisions or inquiries.',
      decision: 'return',
      timestamp: new Date().toISOString(),
      date: new Date().toISOString().slice(0, 10),
    };
  } else if (decision === 'reject') {
    nextStatus = 'Rejected';
    finalDecision = 'reject';
    clearanceRecord = {
      role,
      title: ROLE_TITLES[role]?.en || role,
      titleSi: ROLE_TITLES[role]?.si || '',
      userName: req.user.name,
      userEmail: req.user.email,
      userDesignation: req.user.designation || ROLE_TITLES[role]?.en || role,
      signature: signature || null,
      remarks: note || 'Rejected by secretariat authority.',
      decision: 'reject',
      timestamp: new Date().toISOString(),
      date: new Date().toISOString().slice(0, 10),
    };
  } else if (decision === 'approve' || decision === 'recommend_president') {
    const isSecretaryOrAdmin = ['secretary', 'authorized_official', 'admin'].includes(role);
    if (!isSecretaryOrAdmin) {
      return res.status(403).json({ error: 'Only the Ministry Secretary or Administrator can submit this recommendation.' });
    }
    if (!signature || typeof signature !== 'string' || !signature.trim()) {
      return res.status(400).json({ error: 'Please draw and add your digital signature.' });
    }
    // As per constitutional procedure: Secretary recommends and submits to President for final order
    nextStatus = 'Pending Presidential Approval';
    finalDecision = 'forward_president';
    clearanceRecord = {
      role,
      title: ROLE_TITLES[role]?.en || role,
      titleSi: ROLE_TITLES[role]?.si || '',
      userName: req.user.name,
      userEmail: req.user.email,
      userDesignation: req.user.designation || ROLE_TITLES[role]?.en || role,
      ministryName: existingDetails.departmentHeadEndorsement?.ministryName || existingDetails.ministry || '',
      signature,
      submissionText: 'ඉහත නම් සඳහන් නිලධාරියාගේ විදේශ නිවාඩු ඉල්ලීම නිර්දේශ කරනු ලබන අතර ඔබගේ අනුමැතිය සඳහා කාරුණිකව ඉදිරිපත් කරමි.',
      recipient: 'ගරු අමාත්‍යාංශය',
      remarks: note || 'ඉහත නම් සඳහන් නිලධාරියාගේ විදේශ නිවාඩු ඉල්ලීම නිර්දේශ කරනු ලබන අතර ඔබගේ අනුමැතිය සඳහා කාරුණිකව ඉදිරිපත් කරමි.',
      forwardedTo: 'president',
      forwardedToTitle: ROLE_TITLES.president.en,
      decision: 'forward_president',
      timestamp: new Date().toISOString(),
      date: new Date().toISOString().slice(0, 10),
    };
  } else if (decision === 'forward') {
    if (!signature || typeof signature !== 'string' || !signature.trim()) {
      return res.status(400).json({ error: 'Please draw and add your digital signature.' });
    }
    if (!targetRole) {
      return res.status(400).json({ error: 'Please select the next officer in the hierarchy to forward to.' });
    }

    // Strict hierarchy check: target must be higher rank than current user
    const currentRank = MINISTERIAL_RANKS[role] ?? 0;
    const targetRank = MINISTERIAL_RANKS[targetRole] ?? 0;

    if (role !== 'admin' && targetRank <= currentRank) {
      return res.status(400).json({
        error: `Invalid hierarchy routing: You can only forward upward to higher rank officers. An officer of rank "${ROLE_TITLES[role]?.en || role}" cannot select "${ROLE_TITLES[targetRole]?.en || targetRole}".`
      });
    }

    nextStatus = ROLE_TO_STATUS[targetRole] || 'Pending Secretary Approval';
    finalDecision = `forward_${targetRole}`;
    clearanceRecord = {
      role,
      title: ROLE_TITLES[role]?.en || role,
      titleSi: ROLE_TITLES[role]?.si || '',
      userName: req.user.name,
      userEmail: req.user.email,
      userDesignation: req.user.designation || ROLE_TITLES[role]?.en || role,
      signature,
      remarks: note || '',
      forwardedTo: targetRole,
      forwardedToTitle: ROLE_TITLES[targetRole]?.en || targetRole,
      decision: 'forward',
      timestamp: new Date().toISOString(),
      date: new Date().toISOString().slice(0, 10),
    };
  } else {
    return res.status(400).json({ error: 'Invalid decision specified.' });
  }

  const clearances = Array.isArray(existingDetails.secretariatClearances) ? [...existingDetails.secretariatClearances] : [];
  clearances.push(clearanceRecord);

  const updatedDetails = {
    ...existingDetails,
    secretariatClearances: clearances,
    secretaryApproval: (decision === 'approve' || decision === 'recommend_president') ? {
      recipient: 'ගරු අමාත්‍යාංශය',
      submissionText: 'ඉහත නම් සඳහන් නිලධාරියාගේ විදේශ නිවාඩු ඉල්ලීම නිර්දේශ කරනු ලබන අතර ඔබගේ අනුමැතිය සඳහා කාරුණිකව ඉදිරිපත් කරමි.',
      signature,
      signatoryName: req.user.name,
      designation: 'ලේකම්',
      ministry: existingDetails.departmentHeadEndorsement?.ministryName || existingDetails.ministry || '',
      date: new Date().toISOString().slice(0, 10),
      timestamp: new Date().toISOString(),
      remarks: note || ''
    } : existingDetails.secretaryApproval
  };

  try {
    db.exec('BEGIN');
    db.prepare('UPDATE requests SET status = ?, details_json = ? WHERE id = ?').run(
      nextStatus,
      JSON.stringify(updatedDetails),
      requestId
    );

    db.prepare('INSERT INTO approvals (request_id, user_id, decision, note) VALUES (?, ?, ?, ?)').run(
      requestId,
      req.user.id,
      finalDecision,
      String(note).slice(0, 500)
    );

    if (decision === 'forward' && targetRole) {
      sendNotification({
        roleTarget: targetRole,
        requestId,
        title: 'Action Required: Ministerial Leave Clearance',
        message: `Application FV-${String(requestId).padStart(4, '0')} has been endorsed & forwarded by ${ROLE_TITLES[role]?.en || role} ${req.user.name} for your review.`,
        type: 'action_required'
      });
    } else if (decision === 'approve' || decision === 'recommend_president') {
      sendNotification({
        roleTarget: 'president',
        requestId,
        title: 'Action Required: Presidential Approval for Foreign Leave',
        message: `Application FV-${String(requestId).padStart(4, '0')} has been recommended by Ministry Secretary ${req.user.name} and submitted for your final Presidential Order.`,
        type: 'action_required'
      });
    }

    sendNotification({
      userIds: [request.applicant_id],
      requestId,
      title: `Application Status Update: ${nextStatus}`,
      message: `Your foreign leave request FV-${String(requestId).padStart(4, '0')} status updated to "${nextStatus}". Remark: ${note || 'No note'}`,
      type: nextStatus === 'Approved' ? 'success' : (nextStatus === 'Rejected' ? 'error' : 'info')
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  res.json({ success: true, status: nextStatus, details: updatedDetails });
});

// Final Presidential Order / Decision Endpoint (Constitutional Head of State)
app.post('/api/requests/:id/presidential-decision', authenticate, (req, res) => {
  const isPresident = req.user.role === 'president' || req.user.role === 'admin';
  if (!isPresident) {
    return res.status(403).json({ error: 'Only the President or Administrator can record this final decision.' });
  }

  const requestId = Number(req.params.id);
  const request = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
  if (!request) return res.status(404).json({ error: 'Request not found.' });

  const { decision, note = '', signature, date } = req.body || {};
  if (!['approve', 'reject'].includes(decision)) {
    return res.status(400).json({ error: 'Please specify a valid decision ("නිවාඩුව අනුමත කරමි" or "නිවාඩු අනුමත නොකරමි").' });
  }

  if (!signature || typeof signature !== 'string' || !signature.trim()) {
    return res.status(400).json({ error: 'Please draw and add the President digital signature.' });
  }

  const nextStatus = decision === 'approve' ? 'Approved' : 'Rejected';
  const decisionText = decision === 'approve' ? 'නිවාඩුව අනුමත කරමි' : 'නිවාඩු අනුමත නොකරමි';
  const decisionDate = date || new Date().toISOString().slice(0, 10);

  const existingDetails = JSON.parse(request.details_json || '{}');
  const presidentialRecord = {
    decision,
    decisionText,
    userName: req.user.name,
    userEmail: req.user.email,
    userDesignation: req.user.designation || ROLE_TITLES.president.en,
    ministry: existingDetails.departmentHeadEndorsement?.ministryName || existingDetails.ministry || '',
    signature,
    date: decisionDate,
    timestamp: new Date().toISOString(),
    remarks: note || ''
  };

  const updatedDetails = {
    ...existingDetails,
    presidentialDecision: presidentialRecord
  };

  try {
    db.exec('BEGIN');
    db.prepare('UPDATE requests SET status = ?, details_json = ? WHERE id = ?').run(
      nextStatus,
      JSON.stringify(updatedDetails),
      requestId
    );

    db.prepare('INSERT INTO approvals (request_id, user_id, decision, note) VALUES (?, ?, ?, ?)').run(
      requestId,
      req.user.id,
      decision === 'approve' ? 'presidential_approve' : 'presidential_reject',
      `${decisionText}. ${note}`.trim().slice(0, 500)
    );

    // Notify Applicant
    sendNotification({
      userIds: [request.applicant_id],
      requestId,
      title: `Presidential Order: Leave ${decision === 'approve' ? 'Approved' : 'Not Approved'}`,
      message: `Your foreign travel application FV-${String(requestId).padStart(4, '0')} has been officially decided by the President ("${decisionText}"). Remark: ${note || 'None'}`,
      type: decision === 'approve' ? 'success' : 'error'
    });

    // Notify Applicant's Head of Department
    const applicantDeptHeadId = request.department_head_id || findDepartmentHeadId(request.department_id, request.department_name);
    if (applicantDeptHeadId) {
      sendNotification({
        userIds: [applicantDeptHeadId],
        requestId,
        title: `Final Decision on Officer Leave: FV-${String(requestId).padStart(4, '0')}`,
        message: `The President has officially recorded the final order for your officer ${request.applicant_name} ("${decisionText}").`,
        type: decision === 'approve' ? 'success' : 'error'
      });
    }

    // Notify Ministry Secretary
    sendNotification({
      roleTarget: 'secretary',
      requestId,
      title: `Presidential Order Recorded: FV-${String(requestId).padStart(4, '0')}`,
      message: `The President has officially recorded the final order for application FV-${String(requestId).padStart(4, '0')}: "${decisionText}".`,
      type: 'info'
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  res.json({ success: true, status: nextStatus, details: updatedDetails });
});

// Head of Department Official Endorsement & Recommendation (Est. Code & Gen 126 forward)
app.post('/api/requests/:id/department-head-endorsement', authenticate, (req, res) => {
  const isDeptHead = req.user.role === 'department_head' || req.user.role === 'admin';
  if (!isDeptHead) {
    return res.status(403).json({ error: 'Only Department / Institutional Heads or Administrators can submit this endorsement.' });
  }

  const requestId = Number(req.params.id);
  const request = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
  if (!request) return res.status(404).json({ error: 'Request not found.' });

  const {
    myNo,
    ministryName,
    officerSalutation,
    actingArrangementsCertified,
    noDisciplinaryActionCertified,
    primeMinisterPermission,
    recommendation,
    remarks,
    date,
    signature,
    action, // 'forward_official', 'forward_minister', 'forward_president', 'return', 'reject'
    targetAuthority
  } = req.body || {};

  if (!signature || typeof signature !== 'string' || !signature.trim()) {
    return res.status(400).json({ error: 'Please draw and add your digital signature as Head of Department.' });
  }

  if (!['recommended', 'not_recommended'].includes(recommendation)) {
    return res.status(400).json({ error: 'Please select whether leave is recommended or not recommended.' });
  }

  if (recommendation === 'recommended' && (!actingArrangementsCertified || !noDisciplinaryActionCertified)) {
    return res.status(400).json({ error: 'You must formally certify the acting arrangements and clearance of disciplinary proceedings.' });
  }

  let nextStatus;
  let finalDecision;
  const authority = targetAuthority || (action?.startsWith('forward_') ? action.replace('forward_', '') : 'authorized_official');

  if (recommendation === 'recommended') {
    // Correct Flow Step 2: Department Head forwards to Subject Officer (Reviewer) for leave assessment & note sheet
    nextStatus = 'Pending Review';
    finalDecision = 'endorse_forward_reviewer';
  } else {
    if (action === 'reject') {
      nextStatus = 'Rejected';
      finalDecision = 'reject';
    } else {
      nextStatus = 'Returned';
      finalDecision = 'return';
    }
  }

  const existingDetails = JSON.parse(request.details_json || '{}');
  const resolvedMinistryName = String(ministryName || existingDetails.ministry || '').trim();
  if (!resolvedMinistryName) {
    return res.status(400).json({ error: 'Please provide the ministry name for this endorsement.' });
  }
  if (!['obtained', 'not_applicable'].includes(primeMinisterPermission)) {
    return res.status(400).json({ error: 'Please select the Prime Minister permission status.' });
  }
  const applicantUser = db.prepare('SELECT salutation FROM users WHERE id = ?').get(request.applicant_id);
  const defSalutation = (officerSalutation && officerSalutation !== 'Mr./Mrs./Miss')
    ? officerSalutation
    : (existingDetails.salutation || applicantUser?.salutation || '');

  const endorsementRecord = {
    myNo: myNo || `FV-${String(requestId).padStart(4, '0')}/HR/${new Date().getFullYear()}`,
    ministryName: resolvedMinistryName,
    officerSalutation: defSalutation,
    actingArrangementsCertified: Boolean(actingArrangementsCertified),
    noDisciplinaryActionCertified: Boolean(noDisciplinaryActionCertified),
    primeMinisterPermission,
    recommendation,
    remarks: remarks || '',
    date: date || new Date().toISOString().slice(0, 10),
    signature,
    completedAt: new Date().toISOString(),
    completedBy: {
      id: req.user.id,
      name: req.user.name,
      email: req.user.email,
      designation: req.user.designation || 'Head of Department / Institution',
      department: request.department_name || req.user.department_name || ''
    }
  };

  const updatedDetails = {
    ...existingDetails,
    departmentHeadEndorsement: endorsementRecord
  };

  try {
    db.exec('BEGIN');
    db.prepare('UPDATE requests SET details_json = ?, status = ? WHERE id = ?').run(
      JSON.stringify(updatedDetails),
      nextStatus,
      requestId
    );

    const noteText = remarks || (recommendation === 'recommended' ? 'Endorsed and recommended by Head of Department. Forwarded to Subject Officer.' : 'Not recommended by Head of Department');
    db.prepare('INSERT INTO approvals (request_id, user_id, decision, note) VALUES (?, ?, ?, ?)').run(
      requestId,
      req.user.id,
      finalDecision,
      String(noteText).slice(0, 500)
    );

    // Notify Subject Officer (Reviewer) if forwarded
    if (nextStatus === 'Pending Review') {
      sendNotification({
        roleTarget: 'reviewer',
        requestId,
        title: 'Action Required: Subject Officer Assessment & Note Sheet',
        message: `Leave application FV-${String(requestId).padStart(4, '0')} has been endorsed & recommended by ${endorsementRecord.completedBy.department || 'Head of Department'}. Please prepare leave entitlement assessment and note sheet.`,
        type: 'action_required'
      });
    }

    // Notify Applicant
    sendNotification({
      userIds: [request.applicant_id],
      requestId,
      title: `Department Head Action: ${recommendation === 'recommended' ? 'Endorsed & Forwarded' : nextStatus}`,
      message: `Head of Department (${req.user.name}) has completed institutional endorsement: ${recommendation === 'recommended' ? 'Recommended and forwarded to Ministry Secretary' : 'Not recommended / Returned'}.`,
      type: recommendation === 'recommended' ? 'success' : 'info'
    });

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  res.json({
    success: true,
    status: nextStatus,
    endorsement: endorsementRecord,
    details: updatedDetails
  });
});

app.put('/api/requests/:id', authenticate, (req, res) => {
  if (req.user.role === 'erd') {
    return res.status(403).json({ error: 'ERD accounts have read-only access to applications.' });
  }
  const requestId = Number(req.params.id);
  const request = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
  if (!request) return res.status(404).json({ error: 'Request not found.' });

  const isAdmin = req.user.role === 'admin';
  const isOwner = req.user.id === request.applicant_id;
  if (!isAdmin && !isOwner) {
    return res.status(403).json({ error: 'You are not authorized to edit this request.' });
  }

  // Editable statuses (including Rejected)
  const editableStatuses = ['Pending Department Head Approval', 'Pending Review', 'Returned', 'Rejected'];
  if (!isAdmin && !editableStatuses.includes(request.status)) {
    return res.status(400).json({ error: `Cannot edit request in status "${request.status}". Only pending, returned, or rejected requests can be edited.` });
  }

  const { destination, purpose, startDate, endDate, leaveType, details, signature, resubmit, correctionNotes } = req.body || {};
  const isResubmitting = resubmit || ['Rejected', 'Returned'].includes(request.status);
  const currentDetails = JSON.parse(request.details_json || '{}');

  let mergedDetails = {
    ...currentDetails,
    ...(details || {}),
  };
  if (mergedDetails.erdNomination && !hasCompleteErdForm2(mergedDetails)) {
    return res.status(400).json({ error: 'Complete the required ERD Form 2 nominee and programme fields.' });
  }
  if (mergedDetails.studyLeaveAgreementRequired && (!mergedDetails.documents?.appendix8 || !mergedDetails.documents?.appendix15)) {
    return res.status(400).json({ error: 'Appendix 8 and Appendix 15 are required for full-pay study leave.' });
  }

  let newStatus = request.status;

  if (isResubmitting) {
    newStatus = 'Pending Department Head Approval';
    const rejectionHistory = [...(currentDetails.rejectionHistory || [])];
    if (currentDetails.rejectionRecord) {
      rejectionHistory.push({
        ...currentDetails.rejectionRecord,
        archivedAt: new Date().toISOString(),
        resolvedByResubmission: true
      });
    }

    const appliedCorrectionNotes = (correctionNotes || details?.correctionNotes || '').trim();
    const resubmissionRecord = {
      resubmittedAt: new Date().toISOString(),
      resubmittedDate: new Date().toISOString().slice(0, 10),
      resubmittedBy: {
        id: req.user.id,
        name: req.user.name,
        role: req.user.role,
        email: req.user.email
      },
      correctionNotes: appliedCorrectionNotes,
      previousStatus: request.status
    };

    const resubmissionHistory = [...(currentDetails.resubmissionHistory || []), resubmissionRecord];

    mergedDetails = {
      ...mergedDetails,
      rejectionRecord: null,
      rejectionHistory,
      resubmissionRecord,
      resubmissionHistory,
      correctionNotes: appliedCorrectionNotes,
      isResubmitted: true,
      // Reset stages so hierarchy approval cycle restarts afresh
      departmentHeadEndorsement: null,
      officerCompleted: false,
      officerAssessment: null,
      secretariatClearance: null,
      secretaryApproval: null,
      presidentialDecision: null
    };
  }

  const newDestination = destination?.trim() || request.destination;
  const newPurpose = purpose?.trim() || request.purpose;
  const newStartDate = startDate || request.start_date;
  const newEndDate = endDate || request.end_date;
  const newLeaveType = leaveType || request.leave_type;
  const newSignature = signature || request.signature;

  if (newEndDate < newStartDate) {
    return res.status(400).json({ error: 'End date must be on or after start date.' });
  }

  try {
    db.prepare(`
      UPDATE requests
      SET status = ?, destination = ?, purpose = ?, start_date = ?, end_date = ?, leave_type = ?, signature = ?, details_json = ?
      WHERE id = ?
    `).run(
      newStatus,
      newDestination,
      newPurpose,
      newStartDate,
      newEndDate,
      newLeaveType,
      newSignature,
      JSON.stringify(mergedDetails),
      requestId
    );

    if (isResubmitting) {
      const notesSnippet = mergedDetails.correctionNotes ? ` Notes: "${mergedDetails.correctionNotes}"` : '';
      db.prepare('INSERT INTO approvals (request_id, user_id, decision, note) VALUES (?, ?, ?, ?)').run(
        requestId,
        req.user.id,
        'resubmit',
        `Application resubmitted by ${req.user.name} after fixing shortcomings.${notesSnippet}`
      );

      // Notify Department Head
      const targetDeptHeadId = request.department_head_id || findDepartmentHeadId(request.department_id, request.department_name);
      if (targetDeptHeadId) {
        sendNotification({
          userIds: [targetDeptHeadId],
          requestId,
          title: 'Application Resubmitted (අඩුපාඩු සකසා නැවත යොමු කරන ලදී)',
          message: `Application FV-${String(requestId).padStart(4, '0')} has been amended and resubmitted by ${req.user.name}.${notesSnippet}`,
          type: 'application_received'
        });
      }

      // Notify Applicant
      sendNotification({
        userIds: [request.applicant_id],
        requestId,
        title: 'Application Resubmitted Successfully',
        message: `Your application FV-${String(requestId).padStart(4, '0')} has been resubmitted and forwarded to Head of Department for review.`,
        type: 'success'
      });
    } else {
      db.prepare('INSERT INTO approvals (request_id, user_id, decision, note) VALUES (?, ?, ?, ?)').run(
        requestId,
        req.user.id,
        'edit',
        `Application updated by ${req.user.name} (${req.user.role}).`
      );
    }

    const updated = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
    res.json({
      success: true,
      message: isResubmitting
        ? `Request FV-${String(requestId).padStart(4, '0')} resubmitted successfully for review.`
        : `Request FV-${String(requestId).padStart(4, '0')} updated successfully.`,
      request: {
        ...updated,
        details: mergedDetails
      }
    });
  } catch (err) {
    console.error('Error updating request:', err);
    res.status(500).json({ error: 'Failed to update request.' });
  }
});

app.post('/api/requests/:id/reject', authenticate, (req, res) => {
  const requestId = Number(req.params.id);
  const request = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
  if (!request) return res.status(404).json({ error: 'Request not found.' });

  const allowedRoles = ['department_head', 'reviewer', 'assistant_secretary', 'senior_assistant_secretary', 'additional_secretary', 'secretary', 'authorized_official', 'minister', 'president', 'admin'];
  if (!allowedRoles.includes(req.user.role)) {
    return res.status(403).json({ error: 'You are not authorized to reject applications.' });
  }

  const { reason, note, signature } = req.body || {};
  const rejectionNote = (reason || note || '').trim();
  if (!rejectionNote) {
    return res.status(400).json({ error: 'Rejection reason / remarks are required.' });
  }

  const existingDetails = JSON.parse(request.details_json || '{}');
  const rejectionRecord = {
    rejectedBy: {
      id: req.user.id,
      name: req.user.name,
      role: req.user.role,
      designation: req.user.designation || req.user.role,
    },
    reason: rejectionNote,
    signature: signature || null,
    date: new Date().toISOString().slice(0, 10),
    timestamp: new Date().toISOString(),
  };

  const updatedDetails = {
    ...existingDetails,
    rejectionRecord,
  };

  try {
    db.exec('BEGIN');
    db.prepare('UPDATE requests SET status = ?, details_json = ? WHERE id = ?').run(
      'Rejected',
      JSON.stringify(updatedDetails),
      requestId
    );

    db.prepare('INSERT INTO approvals (request_id, user_id, decision, note) VALUES (?, ?, ?, ?)').run(
      requestId,
      req.user.id,
      'reject',
      `Application rejected by ${req.user.name} (${req.user.role}): ${rejectionNote.slice(0, 400)}`
    );

    // Notify Applicant
    sendNotification({
      userIds: [request.applicant_id],
      requestId,
      title: 'Application Rejected (නිවාඩු අනුමත නොකරමි)',
      message: `Your foreign leave application FV-${String(requestId).padStart(4, '0')} has been rejected by ${req.user.name} (${req.user.role}). Reason: ${rejectionNote}`,
      type: 'error'
    });

    // If rejected at ministry level, notify the applicant's department head
    const applicantDeptHeadId = request.department_head_id || findDepartmentHeadId(request.department_id, request.department_name);
    if (applicantDeptHeadId && req.user.id !== applicantDeptHeadId) {
      sendNotification({
        userIds: [applicantDeptHeadId],
        requestId,
        title: `Application Rejected: FV-${String(requestId).padStart(4, '0')}`,
        message: `The foreign leave application for officer ${request.applicant_name} has been rejected by ${req.user.name} (${req.user.role}). Reason: ${rejectionNote}`,
        type: 'error'
      });
    }

    db.exec('COMMIT');
    res.json({ success: true, status: 'Rejected', message: 'Application rejected successfully.' });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: 'Failed to reject request.' });
  }
});

app.delete('/api/requests/:id', authenticate, (req, res) => {
  const requestId = Number(req.params.id);
  const request = db.prepare('SELECT * FROM requests WHERE id = ?').get(requestId);
  if (!request) return res.status(404).json({ error: 'Request not found.' });

  const isAdmin = req.user.role === 'admin';
  const isOwner = req.user.id === request.applicant_id;
  if (!isAdmin && !isOwner) {
    return res.status(403).json({ error: 'You are not authorized to delete this request.' });
  }

  try {
    db.exec('BEGIN');
    db.prepare('DELETE FROM approvals WHERE request_id = ?').run(requestId);
    db.prepare('DELETE FROM request_views WHERE request_id = ?').run(requestId);
    db.prepare('DELETE FROM notifications WHERE request_id = ?').run(requestId);
    db.prepare('DELETE FROM requests WHERE id = ?').run(requestId);
    db.exec('COMMIT');
    res.json({ success: true, message: `Request FV-${String(requestId).padStart(4, '0')} deleted successfully.` });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: 'Failed to delete request.' });
  }
});

// Download Complete Application Dossier as ZIP (7 Items)
app.get('/api/requests/:id/download-zip', authenticate, async (req, res) => {
  const requestId = Number(req.params.id);
  const request = db.prepare(`
    SELECT r.*, u.name AS applicant_name, u.email AS applicant_email, u.salutation AS applicant_salutation,
      d.name AS joined_department_name
    FROM requests r
    JOIN users u ON u.id = r.applicant_id
    LEFT JOIN departments d ON d.id = r.department_id
    WHERE r.id = ?
  `).get(requestId);
  if (!request) return res.status(404).json({ error: 'Request not found.' });

  const isOwner = req.user.id === request.applicant_id;
  const isApprover = ['department_head', 'reviewer', 'assistant_secretary', 'senior_assistant_secretary', 'additional_secretary', 'secretary', 'authorized_official', 'minister', 'president', 'admin'].includes(req.user.role);
  const departmentName = request.joined_department_name || request.department_name;
  const isErdDepartment = erdTrackingDepartments.includes(departmentName);
  const isAssignedSupervisor = req.user.role === 'supervisor' && Boolean(db.prepare(`
    SELECT 1 FROM supervisor_departments sd
    JOIN departments d ON d.id = sd.department_id
    WHERE sd.supervisor_id = ? AND sd.department_id = ? AND d.name IN (${erdTrackingDepartmentNamesSql})
  `).get(req.user.id, request.department_id, ...erdTrackingDepartments));
  if (!isOwner && !isApprover && !(req.user.role === 'erd' && isErdDepartment) && !isAssignedSupervisor) {
    return res.status(403).json({ error: 'You are not authorized to download this application dossier.' });
  }

  try {
    request.department_name = departmentName;
    request.details = JSON.parse(request.details_json || '{}');
    const { filename, buffer } = await generateRequestZip(request);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.send(buffer);
  } catch (err) {
    console.error('Error generating application ZIP archive:', err);
    res.status(500).json({ error: 'Failed to generate application ZIP package.' });
  }
});

app.get('/api/requests/:id/download-letter.docx', authenticate, async (req, res) => {
  const requestId = Number(req.params.id);
  const request = db.prepare(`
    SELECT r.*, u.name AS applicant_name, u.email AS applicant_email, u.salutation AS applicant_salutation,
      d.name AS joined_department_name
    FROM requests r
    JOIN users u ON u.id = r.applicant_id
    LEFT JOIN departments d ON d.id = r.department_id
    WHERE r.id = ?
  `).get(requestId);
  if (!request) return res.status(404).json({ error: 'Request not found.' });

  const isOwner = req.user.id === request.applicant_id;
  const isApprover = ['department_head', 'reviewer', 'assistant_secretary', 'senior_assistant_secretary', 'additional_secretary', 'secretary', 'authorized_official', 'minister', 'president', 'admin'].includes(req.user.role);
  const departmentName = request.joined_department_name || request.department_name;
  const isErdDepartment = erdTrackingDepartments.includes(departmentName);
  const isAssignedSupervisor = req.user.role === 'supervisor' && Boolean(db.prepare(`
    SELECT 1 FROM supervisor_departments sd
    JOIN departments d ON d.id = sd.department_id
    WHERE sd.supervisor_id = ? AND sd.department_id = ? AND d.name IN (${erdTrackingDepartmentNamesSql})
  `).get(req.user.id, request.department_id, ...erdTrackingDepartments));

  if (!isOwner && !isApprover && !(req.user.role === 'erd' && isErdDepartment) && !isAssignedSupervisor) {
    return res.status(403).json({ error: 'You are not authorized to download this letter.' });
  }

  try {
    request.department_name = departmentName;
    request.details = JSON.parse(request.details_json || '{}');
    const buffer = await generateCoveringLetterDocx(request);
    const filename = `FV-${String(requestId).padStart(4, '0')}_Covering_Letter_Draft.docx`;
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.send(buffer);
  } catch (err) {
    console.error('Error generating editable covering letter:', err);
    res.status(500).json({ error: 'Failed to generate editable covering letter.' });
  }
});

// Departments API (Admin registers departments and their heads)
app.get('/api/departments/public', (_req, res) => {
  const departments = db.prepare('SELECT id, name FROM departments ORDER BY name ASC').all();
  res.json(departments);
});

app.get('/api/departments', authenticate, (req, res) => {
  const departments = db.prepare('SELECT * FROM departments ORDER BY id ASC').all();
  res.json(departments);
});

app.post('/api/departments', authenticate, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only administrators can register departments.' });
  const { name, headName, headDesignation, headEmail, headPassword } = req.body || {};
  if (!name?.trim() || !headName?.trim() || !headDesignation?.trim() || !headEmail?.trim() || !headPassword?.trim()) {
    return res.status(400).json({ error: 'Department name, head name, designation, dedicated email, and password are all required.' });
  }

  const cleanName = name.trim();
  const cleanEmail = headEmail.trim().toLowerCase();

  const existingDept = db.prepare('SELECT id FROM departments WHERE lower(name) = lower(?)').get(cleanName);
  if (existingDept) {
    return res.status(400).json({ error: 'A department with this name is already registered.' });
  }

  const existingUser = db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(cleanEmail);
  if (existingUser) {
    return res.status(400).json({ error: 'A user with this official email is already registered.' });
  }

  try {
    db.exec('BEGIN');
    const hash = bcrypt.hashSync(headPassword.trim(), 10);
    const uResult = db.prepare('INSERT INTO users (name, email, role, password_hash, designation, department_name, salutation) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      headName.trim(),
      cleanEmail,
      'department_head',
      hash,
      headDesignation.trim(),
      cleanName,
      ''
    );
    const headUserId = Number(uResult.lastInsertRowid);

    const dResult = db.prepare('INSERT INTO departments (name, head_user_id, head_name, head_email, head_designation) VALUES (?, ?, ?, ?, ?)').run(
      cleanName,
      headUserId,
      headName.trim(),
      cleanEmail,
      headDesignation.trim()
    );
    const deptId = Number(dResult.lastInsertRowid);

    db.prepare('UPDATE users SET department_id = ? WHERE id = ?').run(deptId, headUserId);
    db.exec('COMMIT');

    const created = db.prepare('SELECT * FROM departments WHERE id = ?').get(deptId);
    res.status(201).json(created);
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: err.message || 'Failed to register department' });
  }
});

app.get('/api/supervisor-dashboard/:id', authenticate, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only administrators can open supervisor dashboards.' });
  const supervisorId = Number(req.params.id);
  const supervisor = db.prepare('SELECT id, name, email, role FROM users WHERE id = ?').get(supervisorId);
  if (!supervisor || supervisor.role !== 'supervisor') {
    return res.status(404).json({ error: 'Supervisor account not found.' });
  }

  const departments = db.prepare(`
    SELECT d.id, d.name
    FROM supervisor_departments sd
    JOIN departments d ON d.id = sd.department_id
    WHERE sd.supervisor_id = ?
    ORDER BY d.name
  `).all(supervisorId);

  const departmentIds = departments.map((department) => department.id);
  let requests = [];
  if (departmentIds.length > 0) {
    const placeholders = departmentIds.map(() => '?').join(',');
    requests = db.prepare(`
      SELECT r.*, u.name AS applicant_name, u.email AS applicant_email, u.salutation AS applicant_salutation
      FROM requests r
      JOIN users u ON u.id = r.applicant_id
      WHERE r.department_id IN (${placeholders})
      ORDER BY r.created_at DESC, r.id DESC
    `).all(...departmentIds);
  }

  const approvalQuery = db.prepare(`SELECT a.*, u.name AS approver_name, u.role AS approver_role FROM approvals a JOIN users u ON u.id = a.user_id WHERE a.request_id = ? ORDER BY a.id`);
  const enriched = requests.map((row) => ({
    ...row,
    details: (() => {
      try { return JSON.parse(row.details_json || '{}'); } catch { return {}; }
    })(),
    approvals: approvalQuery.all(row.id)
  }));

  res.json({ supervisor, departments, requests: enriched });
});

app.get('/api/supervisor-assignments', authenticate, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only administrators can view supervisor assignments.' });
  const assignments = db.prepare(`
    SELECT sd.supervisor_id, sd.department_id, d.name AS department_name
    FROM supervisor_departments sd
    JOIN departments d ON d.id = sd.department_id
    ORDER BY sd.supervisor_id, d.name
  `).all();
  res.json(assignments);
});

app.post('/api/supervisor-assignments', authenticate, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only administrators can assign supervisors.' });
  const supervisorId = Number(req.body?.supervisorId);
  const departmentIds = Array.isArray(req.body?.departmentIds)
    ? [...new Set(req.body.departmentIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];

  if (!supervisorId) return res.status(400).json({ error: 'Select a registered user.' });
  if (departmentIds.length === 0) return res.status(400).json({ error: 'Select at least one department.' });

  const supervisor = db.prepare('SELECT id, name, role FROM users WHERE id = ?').get(supervisorId);
  if (!supervisor) return res.status(404).json({ error: 'Selected user was not found.' });
  if (supervisor.role === 'admin') return res.status(400).json({ error: 'An administrator cannot be assigned as a supervisor.' });

  const placeholders = departmentIds.map(() => '?').join(',');
  const validDepartments = db.prepare(`SELECT id, name FROM departments WHERE id IN (${placeholders})`).all(...departmentIds);
  if (validDepartments.length !== departmentIds.length) {
    return res.status(400).json({ error: 'One or more selected departments are invalid.' });
  }

  try {
    db.exec('BEGIN');
    db.prepare('UPDATE users SET role = ?, department_id = NULL, department_name = NULL WHERE id = ?').run('supervisor', supervisorId);
    db.prepare('DELETE FROM supervisor_departments WHERE supervisor_id = ?').run(supervisorId);
    const insertAssignment = db.prepare('INSERT INTO supervisor_departments (supervisor_id, department_id) VALUES (?, ?)');
    departmentIds.forEach((departmentId) => insertAssignment.run(supervisorId, departmentId));
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: err.message || 'Failed to assign supervisor.' });
  }

  res.status(201).json({
    supervisorId,
    departmentIds,
    departments: validDepartments
  });
});

app.delete('/api/departments/:id', authenticate, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only administrators can remove departments.' });
  const deptId = Number(req.params.id);
  const dept = db.prepare('SELECT * FROM departments WHERE id = ?').get(deptId);
  if (!dept) return res.status(404).json({ error: 'Department not found.' });

  const hasRequests = db.prepare('SELECT id FROM requests WHERE department_id = ? LIMIT 1').get(deptId);
  if (hasRequests) {
    return res.status(400).json({ error: 'Cannot delete department because applications have been routed to it.' });
  }

  try {
    db.exec('BEGIN');
    db.prepare('DELETE FROM supervisor_departments WHERE department_id = ?').run(deptId);
    db.prepare('DELETE FROM departments WHERE id = ?').run(deptId);
    if (dept.head_user_id) {
      db.prepare('UPDATE users SET department_id = NULL WHERE id = ?').run(dept.head_user_id);
    }
    db.exec('COMMIT');
    res.json({ success: true, message: `Department "${dept.name}" removed.` });
  } catch (err) {
    db.exec('ROLLBACK');
    res.status(500).json({ error: 'Failed to delete department.' });
  }
});

app.get('/api/users', authenticate, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only administrators can view users.' });
  const users = db.prepare('SELECT id, name, email, role, department_id, department_name, designation, salutation FROM users ORDER BY id ASC').all();
  res.json(users);
});

app.post('/api/users', authenticate, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only administrators can add users.' });
  const { name, email, role, password, designation, departmentId, departmentName, salutation } = req.body || {};
  if (!name || !email || !role || !password) {
    return res.status(400).json({ error: 'Name, email, role, and password are required.' });
  }
  if (typeof password !== 'string' || password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  const validRoles = ['admin', 'applicant', 'supervisor', 'erd', 'reviewer', 'department_head', 'authorized_official', 'minister', 'president', 'assistant_secretary', 'senior_assistant_secretary', 'additional_secretary', 'secretary'];
  if (!validRoles.includes(role)) {
    return res.status(400).json({ error: 'Invalid role selected.' });
  }
  let department = null;
  if (departmentId) {
    const parsedDepartmentId = Number(departmentId);
    if (!Number.isInteger(parsedDepartmentId) || parsedDepartmentId < 1) {
      return res.status(400).json({ error: 'Select a valid department.' });
    }
    department = db.prepare('SELECT id, name FROM departments WHERE id = ?').get(parsedDepartmentId);
    if (!department) return res.status(400).json({ error: 'The selected department was not found.' });
  }
  if (['applicant', 'department_head'].includes(role) && !department) {
    return res.status(400).json({ error: 'Select a department for this portal account.' });
  }
  const existing = db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(email.trim());
  if (existing) {
    return res.status(400).json({ error: 'A user with this email already exists.' });
  }
  const cleanSalutation = ['Mr.', 'Mrs.', 'Miss'].includes(salutation) ? salutation : '';
  const hash = bcrypt.hashSync(password, 10);
  const cleanName = name.trim();
  const cleanEmail = email.trim().toLowerCase();
  const cleanDesignation = designation?.trim() || (role === 'department_head' ? department?.head_designation : null) || null;
  let userId;
  try {
    db.exec('BEGIN');
    userId = Number(db.prepare(`
      INSERT INTO users (name, email, role, password_hash, department_id, department_name, designation, salutation)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      cleanName,
      cleanEmail,
      role,
      hash,
      department?.id || null,
      department?.name || departmentName?.trim() || null,
      cleanDesignation,
      cleanSalutation
    ).lastInsertRowid);
    if (role === 'department_head') {
      db.prepare(`
        UPDATE departments
        SET head_user_id = ?, head_name = ?, head_email = ?, head_designation = ?
        WHERE id = ?
      `).run(userId, cleanName, cleanEmail, cleanDesignation, department.id);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: error.message || 'Failed to create user.' });
  }
  res.status(201).json({
    id: userId,
    name: cleanName,
    email: cleanEmail,
    role,
    department_id: department?.id || null,
    department_name: department?.name || departmentName?.trim() || null,
    designation: cleanDesignation,
    salutation: cleanSalutation
  });
});

app.put('/api/users/:id', authenticate, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only administrators can edit users.' });
  const targetId = Number(req.params.id);
  const target = db.prepare('SELECT * FROM users WHERE id = ?').get(targetId);
  if (!target) return res.status(404).json({ error: 'User not found.' });

  const { name, email, role, password, designation, departmentId, departmentName, salutation, departmentIds } = req.body || {};
  if (!name?.trim() || !email?.trim() || !role) {
    return res.status(400).json({ error: 'Name, email, and role are required.' });
  }
  const validRoles = ['admin', 'applicant', 'supervisor', 'erd', 'reviewer', 'department_head', 'authorized_official', 'minister', 'president', 'assistant_secretary', 'senior_assistant_secretary', 'additional_secretary', 'secretary'];
  if (!validRoles.includes(role)) return res.status(400).json({ error: 'Invalid role selected.' });

  const cleanEmail = email.trim().toLowerCase();
  const existing = db.prepare('SELECT id FROM users WHERE lower(email) = lower(?) AND id <> ?').get(cleanEmail, targetId);
  if (existing) return res.status(400).json({ error: 'A user with this email already exists.' });
  if (password && password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });

  let department = null;
  if (Number(departmentId) > 0) {
    department = db.prepare('SELECT id, name FROM departments WHERE id = ?').get(Number(departmentId));
  } else if (departmentName?.trim()) {
    department = db.prepare('SELECT id, name FROM departments WHERE lower(name) = lower(?)').get(departmentName.trim());
  }
  if (departmentId && !department) return res.status(400).json({ error: 'The selected department was not found.' });
  if (['applicant', 'department_head'].includes(role) && !department) {
    return res.status(400).json({ error: 'Select a department for this portal account.' });
  }

  const cleanSalutation = ['Mr.', 'Mrs.', 'Miss'].includes(salutation) ? salutation : (target.salutation || '');
  const passwordHash = password ? bcrypt.hashSync(password, 10) : null;

  try {
    db.exec('BEGIN');
    if (passwordHash) {
      db.prepare(`
        UPDATE users SET name = ?, email = ?, role = ?, password_hash = ?, designation = ?, department_id = ?, department_name = ?, salutation = ?
        WHERE id = ?
      `).run(
        name.trim(), cleanEmail, role, passwordHash, designation?.trim() || null,
        department?.id || null, department?.name || departmentName?.trim() || null,
        cleanSalutation, targetId
      );
    } else {
      db.prepare(`
        UPDATE users SET name = ?, email = ?, role = ?, designation = ?, department_id = ?, department_name = ?, salutation = ?
        WHERE id = ?
      `).run(
        name.trim(), cleanEmail, role, designation?.trim() || null,
        department?.id || null, department?.name || departmentName?.trim() || null,
        cleanSalutation, targetId
      );
    }

    db.prepare('DELETE FROM supervisor_departments WHERE supervisor_id = ?').run(targetId);
    if (target.role === 'department_head') {
      db.prepare('UPDATE departments SET head_user_id = NULL WHERE head_user_id = ?').run(targetId);
    }
    if (role === 'department_head') {
      db.prepare(`
        UPDATE departments
        SET head_user_id = ?, head_name = ?, head_email = ?, head_designation = ?
        WHERE id = ?
      `).run(targetId, name.trim(), cleanEmail, designation?.trim() || null, department.id);
    }
    if (role === 'supervisor' && Array.isArray(departmentIds)) {
      const insertAssignment = db.prepare('INSERT OR IGNORE INTO supervisor_departments (supervisor_id, department_id) VALUES (?, ?)');
      departmentIds.map(Number).filter((id) => Number.isInteger(id) && id > 0).forEach((departmentIdToAssign) => {
        const validDepartment = db.prepare('SELECT id FROM departments WHERE id = ?').get(departmentIdToAssign);
        if (validDepartment) insertAssignment.run(targetId, departmentIdToAssign);
      });
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    return res.status(500).json({ error: err.message || 'Failed to update user.' });
  }

  const updated = db.prepare('SELECT id, name, email, role, department_id, department_name, designation, salutation FROM users WHERE id = ?').get(targetId);
  res.json(updated);
});

app.delete('/api/users/:id', authenticate, (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Only administrators can delete users.' });
  const targetId = Number(req.params.id);
  if (targetId === req.user.id) return res.status(400).json({ error: 'You cannot delete your own administrator account.' });
  const hasRequests = db.prepare('SELECT id FROM requests WHERE applicant_id = ? LIMIT 1').get(targetId);
  if (hasRequests) return res.status(400).json({ error: 'Cannot delete user because they have submitted requests.' });
  db.prepare('UPDATE departments SET head_user_id = NULL WHERE head_user_id = ?').run(targetId);
  db.prepare('DELETE FROM supervisor_departments WHERE supervisor_id = ?').run(targetId);
  db.prepare('DELETE FROM users WHERE id = ?').run(targetId);
  res.json({ success: true });
});

app.post('/api/requests/:id/decision', authenticate, (req, res) => {
  const { decision, note = '', targetAuthority } = req.body || {};
  const request = db.prepare('SELECT * FROM requests WHERE id = ?').get(req.params.id);
  if (!request) return res.status(404).json({ error: 'Request not found.' });

  const role = req.user.role;
  let nextStatus;

  // Department Head actions
  if (role === 'department_head' || (role === 'admin' && request.status === 'Pending Department Head Approval')) {
    if (decision === 'forward_reviewer' || decision === 'recommend') {
      nextStatus = 'Pending Review';
    } else if (decision === 'forward_official' || targetAuthority === 'authorized_official') {
      nextStatus = 'Pending Official Authorization';
    } else if (decision === 'forward_minister' || targetAuthority === 'minister') {
      nextStatus = 'Pending Minister Approval';
    } else if (decision === 'forward_president' || targetAuthority === 'president') {
      nextStatus = 'Pending Presidential Approval';
    } else if (decision === 'approve') {
      nextStatus = 'Approved';
    } else if (decision === 'return') {
      nextStatus = 'Returned';
    } else if (decision === 'reject') {
      nextStatus = 'Rejected';
    }
  }

  // Reviewer actions (reviews application and forwards to Authority)
  if ((role === 'reviewer' || role === 'admin') && !nextStatus) {
    if (decision === 'forward_assistant_secretary') {
      nextStatus = 'Pending Assistant Secretary Review';
    } else if (decision === 'forward_senior_assistant_secretary') {
      nextStatus = 'Pending Senior Assistant Secretary Review';
    } else if (decision === 'forward_additional_secretary') {
      nextStatus = 'Pending Additional Secretary Review';
    } else if (decision === 'forward_secretary' || decision === 'forward_official' || targetAuthority === 'authorized_official') {
      nextStatus = 'Pending Secretary Approval';
    } else if (decision === 'forward_minister' || targetAuthority === 'minister') {
      nextStatus = 'Pending Minister Approval';
    } else if (decision === 'forward_president' || targetAuthority === 'president') {
      nextStatus = 'Pending Presidential Approval';
    } else if (decision === 'return') {
      nextStatus = 'Returned';
    } else if (decision === 'reject') {
      nextStatus = 'Rejected';
    }
  }

  // Ministry Secretariat roles (Assistant Sec, Senior Asst Sec, Addl Sec, Secretary)
  const isSecretariat = ['assistant_secretary', 'senior_assistant_secretary', 'additional_secretary', 'secretary'].includes(role);
  if (isSecretariat && !nextStatus) {
    if (decision === 'approve' && role === 'secretary') {
      nextStatus = 'Approved';
    } else if (decision === 'return') {
      nextStatus = 'Returned';
    } else if (decision === 'reject') {
      nextStatus = 'Rejected';
    } else if (decision?.startsWith('forward_') || targetAuthority) {
      const target = targetAuthority || decision.replace('forward_', '');
      nextStatus = ROLE_TO_STATUS[target] || 'Pending Secretary Approval';
    }
  }

  // Authority actions (Official Authorized, Minister, President)
  const isAuthority = ['authorized_official', 'minister', 'president', 'admin'].includes(role);
  if (isAuthority && !nextStatus) {
    if (decision === 'approve') {
      nextStatus = 'Approved';
    } else if (decision === 'return') {
      nextStatus = 'Returned';
    } else if (decision === 'reject') {
      nextStatus = 'Rejected';
    }
  }

  // Admin fallback for any direct action
  if (role === 'admin' && !nextStatus) {
    if (decision === 'approve') nextStatus = 'Approved';
    else if (decision === 'return') nextStatus = 'Returned';
    else if (decision === 'reject') nextStatus = 'Rejected';
  }

  if (!nextStatus) {
    return res.status(403).json({ error: 'Your role cannot perform this action at the current stage.' });
  }

  try {
    db.exec('BEGIN');
    db.prepare('UPDATE requests SET status = ? WHERE id = ?').run(nextStatus, request.id);
    db.prepare('INSERT INTO approvals (request_id, user_id, decision, note) VALUES (?, ?, ?, ?)').run(
      request.id,
      req.user.id,
      decision,
      String(note).slice(0, 500)
    );

    if (targetAuthority) {
      sendNotification({
        roleTarget: targetAuthority,
        requestId: request.id,
        title: 'Action Required: Foreign Leave Clearance',
        message: `Request FV-${String(request.id).padStart(4, '0')} has been submitted for your formal clearance / approval.`,
        type: 'action_required'
      });
    }

    sendNotification({
      userIds: [request.applicant_id],
      requestId: request.id,
      title: `Application Status Update: ${nextStatus}`,
      message: `Your foreign travel application FV-${String(request.id).padStart(4, '0')} has been updated to "${nextStatus}". Remark: ${note || 'No additional note'}`,
      type: nextStatus === 'Approved' ? 'success' : (nextStatus === 'Rejected' ? 'error' : 'info')
    });

    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  res.json({ status: nextStatus });
});

app.get('/api/notifications', authenticate, (req, res) => {
  let notifications;
  let unreadCount = 0;

  if (req.user.role === 'applicant') {
    // Applicants ONLY ever see notifications specifically targeted to their user ID or their own applications
    notifications = db.prepare(`
      SELECT n.*, r.destination, r.status AS request_status
      FROM notifications n
      LEFT JOIN requests r ON r.id = n.request_id
      WHERE n.user_id = ? OR (n.user_id IS NULL AND n.role_target IS NULL AND r.applicant_id = ?)
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT 40
    `).all(req.user.id, req.user.id);

    unreadCount = db.prepare(`
      SELECT COUNT(*) AS count
      FROM notifications n
      LEFT JOIN requests r ON r.id = n.request_id
      WHERE n.is_read = 0 AND (n.user_id = ? OR (n.user_id IS NULL AND n.role_target IS NULL AND r.applicant_id = ?))
    `).get(req.user.id, req.user.id).count;
  } else if (req.user.role === 'department_head') {
    // Department Heads ONLY see notifications addressed to them, or notifications for their department's requests
    notifications = db.prepare(`
      SELECT n.*, r.destination, r.status AS request_status
      FROM notifications n
      LEFT JOIN requests r ON r.id = n.request_id
      WHERE n.user_id = ? OR (
        n.user_id IS NULL AND n.role_target = 'department_head' AND (
          r.department_id = ? OR r.department_head_id = ? OR r.department_name = ?
        )
      )
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT 40
    `).all(req.user.id, req.user.department_id || 0, req.user.id, req.user.department_name || '');

    unreadCount = db.prepare(`
      SELECT COUNT(*) AS count
      FROM notifications n
      LEFT JOIN requests r ON r.id = n.request_id
      WHERE n.is_read = 0 AND (
        n.user_id = ? OR (
          n.user_id IS NULL AND n.role_target = 'department_head' AND (
            r.department_id = ? OR r.department_head_id = ? OR r.department_name = ?
          )
        )
      )
    `).get(req.user.id, req.user.department_id || 0, req.user.id, req.user.department_name || '').count;
  } else if (req.user.role === 'admin') {
    // Admins only see notifications specifically for their user ID or explicitly addressed to admin
    notifications = db.prepare(`
      SELECT n.*, r.destination, r.status AS request_status
      FROM notifications n
      LEFT JOIN requests r ON r.id = n.request_id
      WHERE n.user_id = ? OR (n.user_id IS NULL AND n.role_target = 'admin')
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT 40
    `).all(req.user.id);

    unreadCount = db.prepare(`
      SELECT COUNT(*) AS count
      FROM notifications n
      WHERE n.is_read = 0 AND (n.user_id = ? OR (n.user_id IS NULL AND n.role_target = 'admin'))
    `).get(req.user.id).count;
  } else {
    // Ministry officials (reviewer, assistant_secretary, senior_assistant_secretary, additional_secretary, secretary, authorized_official, minister, president)
    notifications = db.prepare(`
      SELECT n.*, r.destination, r.status AS request_status
      FROM notifications n
      LEFT JOIN requests r ON r.id = n.request_id
      WHERE n.user_id = ? OR (n.user_id IS NULL AND n.role_target = ?)
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT 40
    `).all(req.user.id, req.user.role);

    unreadCount = db.prepare(`
      SELECT COUNT(*) AS count
      FROM notifications n
      WHERE n.is_read = 0 AND (n.user_id = ? OR (n.user_id IS NULL AND n.role_target = ?))
    `).get(req.user.id, req.user.role).count;
  }

  res.json({ notifications, unreadCount });
});

app.post('/api/notifications/:id/read', authenticate, (req, res) => {
  db.prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND (user_id = ? OR user_id IS NULL)`).run(req.params.id, req.user.id);
  res.json({ success: true });
});

app.post('/api/notifications/read-all', authenticate, (req, res) => {
  if (req.user.role === 'applicant') {
    db.prepare(`
      UPDATE notifications SET is_read = 1
      WHERE user_id = ? OR (user_id IS NULL AND role_target IS NULL AND request_id IN (SELECT id FROM requests WHERE applicant_id = ?))
    `).run(req.user.id, req.user.id);
  } else if (req.user.role === 'department_head') {
    db.prepare(`
      UPDATE notifications SET is_read = 1
      WHERE user_id = ? OR (
        user_id IS NULL AND role_target = 'department_head' AND request_id IN (
          SELECT id FROM requests WHERE department_id = ? OR department_head_id = ? OR department_name = ?
        )
      )
    `).run(req.user.id, req.user.department_id || 0, req.user.id, req.user.department_name || '');
  } else {
    db.prepare(`
      UPDATE notifications SET is_read = 1
      WHERE user_id = ? OR (user_id IS NULL AND role_target = ?)
    `).run(req.user.id, req.user.role);
  }
  res.json({ success: true });
});

app.listen(port, () => console.log(`Portal API listening at http://localhost:${port}`));