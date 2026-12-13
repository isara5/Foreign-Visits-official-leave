import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { db } from './database.js';

const departments = [
  {
    name: 'Information and Communication Technology Agency and Allied Institutions (ICTA)',
    headName: 'ICTA Demo Department Head',
    headEmail: 'head.icta@foring.gov.lk',
    headDesignation: 'Chief Executive Officer',
  },
  {
    name: 'Sri Lanka Computer Emergency Readiness Team (SLCERT)',
    headName: 'SLCERT Demo Department Head',
    headEmail: 'head.cert@foring.gov.lk',
    headDesignation: 'Director / CEO',
  },
  {
    name: 'Sri Lanka Telecom and its Subsidiaries and Allied Institutions (SLT)',
    headName: 'SLT Demo Department Head',
    headEmail: 'head.slt@foring.gov.lk',
    headDesignation: 'Group Chief Executive Officer',
  },
  {
    name: 'Department of Registration of Person (DRP)',
    headName: 'DRP Demo Department Head',
    headEmail: 'head.drp@foring.gov.lk',
    headDesignation: 'Commissioner General',
  },
  {
    name: 'Telecommunication Regulatory Commission of Sri Lanka and Allied Institutions (TRCSL)',
    headName: 'TRCSL Demo Department Head',
    headEmail: 'head.trcsl@foring.gov.lk',
    headDesignation: 'Director General',
  },
  {
    name: 'Colombo Lotus Tower Management Company (Pvt) Ltd',
    headName: 'Lotus Tower Demo Department Head',
    headEmail: 'head.lotustower@foring.gov.lk',
    headDesignation: 'Chief Executive Officer',
  },
  {
    name: 'Ministry of Digital Economy (MODE)',
    headName: 'MODE Demo Department Head',
    headEmail: 'head.mode@foring.gov.lk',
    headDesignation: 'Ministry Secretary',
  },
  {
    name: 'GovTech Sri Lanka (Pvt) Ltd',
    headName: 'GovTech Demo Department Head',
    headEmail: 'head.govtech@foring.gov.lk',
    headDesignation: 'Chief Executive Officer',
  },
  {
    name: 'Digitalization of Terrestrial Television Broadcasting (DTTB) Project',
    headName: 'DTTB Demo Department Head',
    headEmail: 'head.dttb@foring.gov.lk',
    headDesignation: 'Project Director',
  },
  {
    name: 'Data Protection Authority (DPA)',
    headName: 'DPA Demo Department Head',
    headEmail: 'head.dpa@foring.gov.lk',
    headDesignation: 'Director General',
  },
];

const trackingDepartments = [
  'Sri Lanka Telecom and its Subsidiaries and Allied Institutions (SLT)',
  'Telecommunication Regulatory Commission of Sri Lanka and Allied Institutions (TRCSL)',
  'Colombo Lotus Tower Management Company (Pvt) Ltd',
  'GovTech Sri Lanka (Pvt) Ltd',
];

const demoUsers = [
  { name: 'Portal Administrator', email: 'admin@foring.gov.lk', role: 'admin', designation: 'System Administrator', label: 'Administrator' },
  { name: 'Demo Applicant', email: 'officer@foring.gov.lk', role: 'applicant', designation: 'Staff Officer', label: 'Applicant Officer' },
  { name: 'Demo Reviewing Officer', email: 'reviewer@foring.gov.lk', role: 'reviewer', designation: 'Subject Officer', label: 'Subject Officer' },
  { name: 'Demo Assistant Secretary', email: 'asst.sec@foring.gov.lk', role: 'assistant_secretary', designation: 'Assistant Secretary', label: 'Assistant Secretary' },
  { name: 'Demo Senior Assistant Secretary', email: 'senior.asst.sec@foring.gov.lk', role: 'senior_assistant_secretary', designation: 'Senior Assistant Secretary', label: 'Senior Assistant Secretary' },
  { name: 'Demo Additional Secretary', email: 'addl.sec@foring.gov.lk', role: 'additional_secretary', designation: 'Additional Secretary', label: 'Additional Secretary' },
  { name: 'Demo Secretary', email: 'secretary@foring.gov.lk', role: 'secretary', designation: 'Ministry Secretary', label: 'Ministry Secretary' },
  { name: 'ERD Demo Officer', email: 'erd@foring.gov.lk', role: 'erd', designation: 'ERD Tracking Officer', label: 'ERD Officer' },
  { name: 'Supervisor Demo Officer', email: 'supervisor@foring.gov.lk', role: 'supervisor', designation: 'Department Supervisor', label: 'Supervisor' },
  ...departments
    .filter((department) => trackingDepartments.includes(department.name))
    .map((department) => ({
      name: department.headName,
      email: department.headEmail,
      role: 'department_head',
      designation: department.headDesignation,
      label: `Department Head (${department.name.match(/\(([^()]*)\)$/)?.[1] || department.name})`,
    })),
];

const demoPassword = process.env.DEMO_PASSWORD || randomBytes(12).toString('base64url');
const insertedAccounts = [];

db.exec('BEGIN');
try {
  for (const department of departments) {
    db.prepare(`
      INSERT INTO departments (name, head_name, head_email, head_designation)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(name) DO NOTHING
    `).run(department.name, department.headName, department.headEmail, department.headDesignation);

    const storedDepartment = db.prepare('SELECT id FROM departments WHERE name = ?').get(department.name);
    const account = db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(department.headEmail);
    let userId = account?.id;
    if (!userId) {
      userId = Number(db.prepare(`
        INSERT INTO users (name, email, role, password_hash, designation, department_id, department_name, salutation)
        VALUES (?, ?, 'department_head', ?, ?, ?, ?, '')
      `).run(
        department.headName,
        department.headEmail.toLowerCase(),
        bcrypt.hashSync(demoPassword, 10),
        department.headDesignation,
        storedDepartment.id,
        department.name
      ).lastInsertRowid);
      insertedAccounts.push(department.headEmail);
    } else {
      db.prepare(`
        UPDATE users SET department_id = COALESCE(department_id, ?),
          department_name = COALESCE(department_name, ?)
        WHERE id = ?
      `).run(storedDepartment.id, department.name, userId);
    }

    db.prepare(`
      UPDATE departments SET head_user_id = COALESCE(head_user_id, ?)
      WHERE id = ?
    `).run(userId, storedDepartment.id);
  }

  for (const departmentName of trackingDepartments) {
    db.prepare(`
      INSERT INTO erd_tracking_departments (department_id)
      SELECT id FROM departments WHERE name = ?
      ON CONFLICT(department_id) DO NOTHING
    `).run(departmentName);
  }

  for (const user of demoUsers) {
    let existing = db.prepare('SELECT id FROM users WHERE lower(email) = lower(?)').get(user.email);
    let userId = existing?.id;
    if (!userId) {
      userId = Number(db.prepare(`
        INSERT INTO users (name, email, role, password_hash, designation, salutation)
        VALUES (?, ?, ?, ?, ?, '')
      `).run(user.name, user.email, user.role, bcrypt.hashSync(demoPassword, 10), user.designation).lastInsertRowid);
      insertedAccounts.push(user.email);
    }
    db.prepare(`
      INSERT INTO demo_accounts (user_id, display_label, sort_order)
      VALUES (?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET display_label = excluded.display_label, sort_order = excluded.sort_order
    `).run(userId, user.label, demoUsers.indexOf(user));
  }

  const departmentHeadRows = db.prepare(`
    SELECT id, head_user_id FROM departments
    WHERE name IN (SELECT d.name FROM departments d JOIN erd_tracking_departments etd ON etd.department_id = d.id)
  `).all();
  const demoSupervisorId = db.prepare('SELECT id FROM users WHERE lower(email) = ?').get('supervisor@foring.gov.lk').id;
  for (const department of departmentHeadRows) {
    db.prepare(`
      INSERT INTO supervisor_departments (supervisor_id, department_id)
      VALUES (?, ?)
      ON CONFLICT(supervisor_id, department_id) DO NOTHING
    `).run(demoSupervisorId, department.id);
  }

  let opportunity = db.prepare('SELECT id, deadline FROM nomination_opportunities WHERE program_code = ?').get('ERD-DEMO-001');
  if (!opportunity) {
    const opportunityId = Number(db.prepare(`
      INSERT INTO nomination_opportunities (title, program_code, description, deadline, created_by)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      'Digital Government Capacity Building Programme',
      'ERD-DEMO-001',
      'Demo nomination call for testing the ERD-to-supervision-to-department workflow.',
      new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      db.prepare('SELECT id FROM users WHERE lower(email) = ?').get('erd@foring.gov.lk').id
    ).lastInsertRowid);
    opportunity = { id: opportunityId, deadline: '' };
  }
  const today = new Date().toISOString().slice(0, 10);
  if (opportunity.deadline && opportunity.deadline < today) {
    db.prepare('UPDATE nomination_opportunities SET deadline = ? WHERE id = ?')
      .run(new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10), opportunity.id);
  }
  const sendDemoCall = db.prepare(`
    INSERT INTO nomination_dispatches (opportunity_id, department_id, sent_by)
    VALUES (?, ?, ?)
    ON CONFLICT(opportunity_id, department_id) DO NOTHING
  `);
  for (const departmentName of trackingDepartments) {
    const department = db.prepare('SELECT id FROM departments WHERE name = ?').get(departmentName);
    sendDemoCall.run(opportunity.id, department.id, demoSupervisorId);
  }
  const sltDepartment = db.prepare('SELECT id, head_user_id FROM departments WHERE name = ?').get(trackingDepartments[0]);
  const hasDemoSubmission = db.prepare(`
    SELECT 1 FROM nomination_submissions
    WHERE opportunity_id = ? AND department_id = ?
  `).get(opportunity.id, sltDepartment.id);
  if (!hasDemoSubmission) {
    db.prepare(`
      INSERT INTO nomination_submissions (opportunity_id, department_id, submitted_by, nominee_name, form_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      opportunity.id,
      sltDepartment.id,
      sltDepartment.head_user_id,
      'Demo Nominee',
      JSON.stringify({
        erdForm2: {
          programTitle: 'Digital Government Capacity Building Programme',
          programCode: 'ERD-DEMO-001',
          nomineeName: 'Demo Nominee',
          nomineeNIC: 'TEST-NIC',
          nomineeEmail: 'demo.nominee@example.test',
          nomineePhone: '0000000000',
          nomineeDesignation: 'Demo Officer',
          nomineeService: 'Public Service',
          emergencyContactName: 'Demo Contact',
          academicQualificationsText: 'Sample qualification for testing',
        },
        documents: {},
      })
    );
  }

  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  throw error;
}

console.log('Demo database records are ready.');
console.log(`Demo accounts: ${db.prepare('SELECT COUNT(*) AS count FROM demo_accounts').get().count}`);
console.log(`Departments: ${db.prepare('SELECT COUNT(*) AS count FROM departments').get().count}`);
console.log(`Nomination calls: ${db.prepare('SELECT COUNT(*) AS count FROM nomination_opportunities').get().count}`);
if (insertedAccounts.length) {
  console.log(`New demo account password: ${demoPassword}`);
  console.log(`Accounts created: ${insertedAccounts.join(', ')}`);
}

db.close();
