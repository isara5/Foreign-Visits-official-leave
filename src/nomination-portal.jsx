import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, Building2, CheckCircle2, Clock3, FileText, Plus, Send } from 'lucide-react';

const blankCall = { title: '', programCode: '', description: '', deadline: '' };
const blankNominee = {
  nomineeName: '',
  nomineeNIC: '',
  nomineeEmail: '',
  nomineePhone: '',
  nomineeDesignation: '',
  nomineeService: '',
  nomineeFirstAppointmentDate: '',
  emergencyContactName: '',
  academicQualificationsText: '',
  previousForeignTrainingText: '',
};

function Field({ label, value, onChange, required = false, type = 'text', multiline = false }) {
  const Control = multiline ? 'textarea' : 'input';
  return (
    <label className="nomination-field">
      <span>{label}{required ? ' *' : ''}</span>
      <Control
        type={multiline ? undefined : type}
        value={value}
        onChange={onChange}
        required={required}
        rows={multiline ? 3 : undefined}
      />
    </label>
  );
}

function formatDate(value) {
  if (!value) return '—';
  return new Date(`${value}T00:00:00`).toLocaleDateString();
}

export default function NominationPortal({ user, token, language = 'en' }) {
  const isEnglish = language === 'en';
  const isErd = user.role === 'erd';
  const isSupervisor = user.role === 'supervisor';
  const isAdmin = user.role === 'admin';
  const isDepartmentHead = user.role === 'department_head';
  const [opportunities, setOpportunities] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [selectedDepartmentIds, setSelectedDepartmentIds] = useState({});
  const [selectedOpportunityId, setSelectedOpportunityId] = useState(null);
  const [callForm, setCallForm] = useState(blankCall);
  const [nomineeForm, setNomineeForm] = useState(blankNominee);
  const [erdForm2File, setErdForm2File] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const responses = await Promise.all([
        fetch('/api/nominations', { headers: { Authorization: `Bearer ${token}` } }),
        isSupervisor
          ? fetch('/api/nominations/departments', { headers: { Authorization: `Bearer ${token}` } })
          : Promise.resolve(null),
      ]);
      const [opportunityResponse, departmentResponse] = responses;
      const opportunityData = await opportunityResponse.json();
      if (!opportunityResponse.ok) throw new Error(opportunityData.error || 'Could not load nominations.');
      setOpportunities(opportunityData);
      if (departmentResponse) {
        const departmentData = await departmentResponse.json();
        if (!departmentResponse.ok) throw new Error(departmentData.error || 'Could not load assigned departments.');
        setDepartments(departmentData);
      }
    } catch (loadError) {
      setError(loadError.message || 'Could not load nominations.');
    }
  }, [isSupervisor, token]);

  useEffect(() => {
    load();
  }, [load]);

  async function submitJson(url, body, successMessage) {
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'The request could not be completed.');
      setSuccess(successMessage);
      await load();
      return true;
    } catch (submitError) {
      setError(submitError.message || 'The request could not be completed.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handlePublish(event) {
    event.preventDefault();
    const saved = await submitJson('/api/nominations', {
      ...callForm,
    }, isEnglish ? 'Nomination call published to supervision.' : 'නාමයෝජනා කැඳවීම අධීක්ෂණයට යොමු කරන ලදී.');
    if (saved) setCallForm(blankCall);
  }

  async function handleDistribute(opportunityId) {
    const departmentIds = selectedDepartmentIds[opportunityId] || [];
    if (!departmentIds.length) {
      setError(isEnglish ? 'Select at least one assigned department.' : 'අවම වශයෙන් එක් පැවරූ දෙපාර්තමේන්තුවක් තෝරන්න.');
      return;
    }
    await submitJson(`/api/nominations/${opportunityId}/distribute`, { departmentIds },
      isEnglish ? 'Nomination call sent to the selected departments.' : 'නාමයෝජනා කැඳවීම තෝරාගත් දෙපාර්තමේන්තු වෙත යවන ලදී.');
  }

  async function handleNominate(event, opportunityId) {
    event.preventDefault();
    let documents = {};
    try {
      if (erdForm2File) {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error('Could not read the ERD Form 2 attachment.'));
          reader.readAsDataURL(erdForm2File);
        });
        documents = { erdForm2Attachment: { name: erdForm2File.name, dataUrl } };
      }
    } catch (readError) {
      setError(readError.message || 'Could not read the ERD Form 2 attachment.');
      return;
    }
    const saved = await submitJson(`/api/nominations/${opportunityId}/submissions`, {
      form: nomineeForm,
      documents,
    }, isEnglish ? 'Officer nomination submitted to ERD supervision.' : 'නිලධාරී නාමයෝජනාව ERD අධීක්ෂණයට යවන ලදී.');
    if (saved) {
      setSelectedOpportunityId(null);
      setNomineeForm(blankNominee);
      setErdForm2File(null);
    }
  }

  function toggleDepartment(opportunityId, departmentId) {
    setSelectedDepartmentIds((current) => {
      const selected = new Set(current[opportunityId] || []);
      if (selected.has(departmentId)) selected.delete(departmentId);
      else selected.add(departmentId);
      return { ...current, [opportunityId]: [...selected] };
    });
  }

  const title = isErd
    ? (isEnglish ? 'ERD Nomination Supervision' : 'ERD නාමයෝජනා අධීක්ෂණය')
    : isDepartmentHead
      ? (isEnglish ? 'Department Nominations' : 'දෙපාර්තමේන්තු නාමයෝජනා')
      : isAdmin
        ? (isEnglish ? 'Nomination Oversight' : 'නාමයෝජනා අධීක්ෂණය')
        : (isEnglish ? 'Nomination Distribution' : 'නාමයෝජනා බෙදාහැරීම');

  return (
    <div className="nomination-workspace">
      <div className="page-heading nomination-heading">
        <div>
          <div className="eyebrow">{isEnglish ? 'ERD TRAINING WORKFLOW' : 'ERD පුහුණු ක්‍රියාවලිය'}</div>
          <h1>{title}</h1>
          <p>
            {isErd
              ? (isEnglish ? 'Publish ERD opportunities to supervision and track department submissions.' : 'ERD අවස්ථා අධීක්ෂණයට යවා දෙපාර්තමේන්තු ඉදිරිපත් කිරීම් නිරීක්ෂණය කරන්න.')
              : isDepartmentHead
                ? (isEnglish ? `Nomination calls sent to ${user.department_name || 'your department'}.` : `ඔබගේ දෙපාර්තමේන්තුවට ලැබුණු නාමයෝජනා කැඳවීම්.`)
                : isSupervisor
                  ? (isEnglish ? 'Forward ERD calls to assigned departments and track submitted nominees.' : 'ERD කැඳවීම් පැවරූ දෙපාර්තමේන්තු වෙත යොමු කර ඉදිරිපත් කළ නාමයෝජනා නිරීක්ෂණය කරන්න.')
                  : (isEnglish ? 'View ERD calls and submitted nominations. Only ERD staff can publish calls.' : 'ERD කැඳවීම් සහ යොමු කළ නාමයෝජනා බලන්න. කැඳවීම් ප්‍රකාශ කළ හැක්කේ ERD නිලධාරීන්ට පමණි.')}
          </p>
        </div>
        <span className="nomination-role"><Building2 size={15} />{user.department_name || user.role}</span>
      </div>

      {error && <div className="nomination-alert error"><AlertCircle size={16} />{error}</div>}
      {success && <div className="nomination-alert success"><CheckCircle2 size={16} />{success}</div>}

      {isErd && (
        <section className="panel-card nomination-create-card">
          <div className="nomination-section-heading">
            <div><span className="eyebrow">{isEnglish ? 'NEW CALL' : 'නව කැඳවීම'}</span><h2>{isEnglish ? 'Publish a training opportunity' : 'පුහුණු අවස්ථාවක් ප්‍රකාශ කරන්න'}</h2></div>
            <FileText size={20} />
          </div>
          <form className="nomination-form-grid" onSubmit={handlePublish}>
            <Field label={isEnglish ? 'Programme title' : 'වැඩසටහන් මාතෘකාව'} value={callForm.title} required onChange={(event) => setCallForm({ ...callForm, title: event.target.value })} />
            <Field label={isEnglish ? 'ERD programme code' : 'ERD වැඩසටහන් කේතය'} value={callForm.programCode} required onChange={(event) => setCallForm({ ...callForm, programCode: event.target.value })} />
            <Field label={isEnglish ? 'Nomination deadline' : 'නාමයෝජනා අවසන් දිනය'} type="date" value={callForm.deadline} required onChange={(event) => setCallForm({ ...callForm, deadline: event.target.value })} />
            <Field label={isEnglish ? 'Programme details and instructions' : 'වැඩසටහන් විස්තර සහ උපදෙස්'} multiline value={callForm.description} required onChange={(event) => setCallForm({ ...callForm, description: event.target.value })} />
            <button className="primary-button nomination-submit" disabled={busy}><Send size={15} />{busy ? '…' : (isEnglish ? 'Publish to supervision' : 'අධීක්ෂණයට යොමු කරන්න')}</button>
          </form>
        </section>
      )}

      <div className="nomination-list-heading">
        <h2>{isEnglish ? 'Nomination calls' : 'නාමයෝජනා කැඳවීම්'}</h2>
        <span>{opportunities.length} {isEnglish ? 'total' : 'මුළු'}</span>
      </div>

      {opportunities.map((opportunity) => {
        const chosenDepartments = selectedDepartmentIds[opportunity.id] || [];
        return (
          <article className="panel-card nomination-call-card" key={opportunity.id}>
            <div className="nomination-call-top">
              <div>
                <span className="nomination-code">{opportunity.program_code}</span>
                <h3>{opportunity.title}</h3>
                <p>{opportunity.description}</p>
              </div>
              <div className="nomination-deadline"><Clock3 size={14} />{isEnglish ? 'Deadline' : 'අවසන් දිනය'}: {formatDate(opportunity.deadline)}</div>
            </div>

            {isSupervisor && opportunity.status === 'published_to_supervision' && (
              <div className="nomination-distribution">
                <h4>{isEnglish ? 'Send to assigned departments' : 'පැවරූ දෙපාර්තමේන්තු වෙත යවන්න'}</h4>
                <div className="nomination-departments">
                  {departments.map((department) => (
                    <label key={department.id}>
                      <input type="checkbox" checked={chosenDepartments.includes(department.id)} onChange={() => toggleDepartment(opportunity.id, department.id)} />
                      {department.name}
                    </label>
                  ))}
                  {!departments.length && <span>{isEnglish ? 'No departments are assigned to your supervisor account.' : 'ඔබගේ ගිණුමට දෙපාර්තමේන්තු පවරා නැත.'}</span>}
                </div>
                <button className="secondary-button" disabled={busy || !departments.length} onClick={() => handleDistribute(opportunity.id)}>
                  <Send size={14} />{isEnglish ? 'Send selected departments' : 'තෝරාගත් දෙපාර්තමේන්තු වෙත යවන්න'}
                </button>
              </div>
            )}

            {isDepartmentHead && (
              <div className="nomination-department-actions">
                <span className="nomination-status"><CheckCircle2 size={14} />{isEnglish ? 'Received by your department' : 'දෙපාර්තමේන්තුවට ලැබී ඇත'}</span>
                <button className="primary-button" onClick={() => setSelectedOpportunityId(selectedOpportunityId === opportunity.id ? null : opportunity.id)}>
                  <Plus size={15} />{isEnglish ? 'Nominate an officer' : 'නිලධාරියෙකු නම් කරන්න'}
                </button>
              </div>
            )}

            {isDepartmentHead && selectedOpportunityId === opportunity.id && (
              <form className="nomination-form-grid nominee-form" onSubmit={(event) => handleNominate(event, opportunity.id)}>
                <div className="nomination-form-intro">
                  <strong>{isEnglish ? 'ERD Form 2 nominee details' : 'ERD Form 2 නාමයෝජනා තොරතුරු'}</strong>
                  <span>{opportunity.program_code} · {opportunity.title}</span>
                </div>
                <Field label={isEnglish ? 'Nominee full name' : 'නාමයෝජිත නිලධාරියාගේ සම්පූර්ණ නම'} value={nomineeForm.nomineeName} required onChange={(event) => setNomineeForm({ ...nomineeForm, nomineeName: event.target.value })} />
                <Field label="NIC" value={nomineeForm.nomineeNIC} required onChange={(event) => setNomineeForm({ ...nomineeForm, nomineeNIC: event.target.value })} />
                <Field label={isEnglish ? 'Nominee email' : 'නිලධාරියාගේ ඊමේල්'} type="email" value={nomineeForm.nomineeEmail} required onChange={(event) => setNomineeForm({ ...nomineeForm, nomineeEmail: event.target.value })} />
                <Field label={isEnglish ? 'Nominee phone' : 'දුරකථන අංකය'} type="tel" value={nomineeForm.nomineePhone} required onChange={(event) => setNomineeForm({ ...nomineeForm, nomineePhone: event.target.value })} />
                <Field label={isEnglish ? 'Designation' : 'තනතුර'} value={nomineeForm.nomineeDesignation} required onChange={(event) => setNomineeForm({ ...nomineeForm, nomineeDesignation: event.target.value })} />
                <Field label={isEnglish ? 'Public service / grade' : 'රාජ්‍ය සේවය / ශ්‍රේණිය'} value={nomineeForm.nomineeService} required onChange={(event) => setNomineeForm({ ...nomineeForm, nomineeService: event.target.value })} />
                <Field label={isEnglish ? 'First appointment date' : 'පළමු පත්වීම් දිනය'} type="date" value={nomineeForm.nomineeFirstAppointmentDate} onChange={(event) => setNomineeForm({ ...nomineeForm, nomineeFirstAppointmentDate: event.target.value })} />
                <Field label={isEnglish ? 'Emergency contact name' : 'හදිසි සම්බන්ධතා නම'} value={nomineeForm.emergencyContactName} required onChange={(event) => setNomineeForm({ ...nomineeForm, emergencyContactName: event.target.value })} />
                <Field label={isEnglish ? 'Academic qualifications' : 'අධ්‍යාපන සුදුසුකම්'} multiline value={nomineeForm.academicQualificationsText} required onChange={(event) => setNomineeForm({ ...nomineeForm, academicQualificationsText: event.target.value })} />
                <Field label={isEnglish ? 'Previous foreign training (last 3 years)' : 'පසුගිය වසර 3 තුළ විදේශ පුහුණුව'} multiline value={nomineeForm.previousForeignTrainingText} onChange={(event) => setNomineeForm({ ...nomineeForm, previousForeignTrainingText: event.target.value })} />
                <label className="nomination-field nomination-file-field">
                  <span>{isEnglish ? 'Attach completed official ERD Form 2 (optional)' : 'පුරවන ලද නිල ERD Form 2 අමුණන්න (විකල්ප)'}</span>
                  <input type="file" accept="application/pdf,image/*" onChange={(event) => setErdForm2File(event.target.files?.[0] || null)} />
                </label>
                <button className="primary-button nomination-submit" disabled={busy}><Send size={15} />{busy ? '…' : (isEnglish ? 'Submit nomination to supervision' : 'නාමයෝජනාව අධීක්ෂණයට යවන්න')}</button>
              </form>
            )}

            {opportunity.dispatches?.length > 0 && (
              <div className="nomination-tracking">
                <h4>{isEnglish ? 'Department distribution' : 'දෙපාර්තමේන්තු වෙත යැවීම'}</h4>
                <div className="nomination-chip-row">{opportunity.dispatches.map((dispatch) => <span className="nomination-chip" key={dispatch.id}>{dispatch.department_name}</span>)}</div>
              </div>
            )}

            {opportunity.submissions?.length > 0 && (
              <div className="nomination-tracking">
                <h4>{isEnglish ? 'Submitted nominees' : 'ඉදිරිපත් කළ නාමයෝජිතයන්'} <span>{opportunity.submissions.length}</span></h4>
                <div className="nomination-submission-list">
                  {opportunity.submissions.map((submission) => (
                    <div className="nomination-submission" key={submission.id}>
                      <div className="nomination-submission-main">
                        <div><strong>{submission.nominee_name}</strong><span>{submission.department_name} · {formatDate(submission.created_at?.slice(0, 10))}</span></div>
                        <details>
                          <summary>{isEnglish ? 'View nominee details' : 'නාමයෝජනා විස්තර බලන්න'}</summary>
                          <dl>
                            <dt>NIC</dt><dd>{submission.form?.erdForm2?.nomineeNIC || '—'}</dd>
                            <dt>{isEnglish ? 'Email / phone' : 'ඊමේල් / දුරකථන'}</dt><dd>{[submission.form?.erdForm2?.nomineeEmail, submission.form?.erdForm2?.nomineePhone].filter(Boolean).join(' · ') || '—'}</dd>
                            <dt>{isEnglish ? 'Designation / service' : 'තනතුර / සේවය'}</dt><dd>{[submission.form?.erdForm2?.nomineeDesignation, submission.form?.erdForm2?.nomineeService].filter(Boolean).join(' · ') || '—'}</dd>
                            <dt>{isEnglish ? 'Academic qualifications' : 'අධ්‍යාපන සුදුසුකම්'}</dt><dd>{submission.form?.erdForm2?.academicQualificationsText || '—'}</dd>
                            <dt>{isEnglish ? 'Emergency contact' : 'හදිසි සම්බන්ධතාව'}</dt><dd>{submission.form?.erdForm2?.emergencyContactName || '—'}</dd>
                            <dt>{isEnglish ? 'Previous foreign training' : 'පෙර විදේශ පුහුණුව'}</dt><dd>{submission.form?.erdForm2?.previousForeignTrainingText || '—'}</dd>
                          </dl>
                          {submission.form?.documents?.erdForm2Attachment?.dataUrl && (
                            <a href={submission.form.documents.erdForm2Attachment.dataUrl} download={submission.form.documents.erdForm2Attachment.name || 'ERD_Form_2'} className="nomination-document-link">
                              {isEnglish ? 'Download official ERD Form 2 attachment' : 'නිල ERD Form 2 ඇමුණුම බාගන්න'}
                            </a>
                          )}
                        </details>
                      </div>
                      <span className="nomination-status"><CheckCircle2 size={14} />{isEnglish ? 'Submitted' : 'යොමු කර ඇත'}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </article>
        );
      })}

      {!opportunities.length && !error && (
        <div className="panel-card nomination-empty">
          <FileText size={26} />
          <strong>{isEnglish ? 'No nomination calls yet' : 'තවමත් නාමයෝජනා කැඳවීම් නැත'}</strong>
          <span>{isErd ? (isEnglish ? 'Publish a call above to start the ERD-to-department workflow.' : 'ERD සිට දෙපාර්තමේන්තු ක්‍රියාවලිය ආරම්භ කිරීමට ඉහත කැඳවීමක් ප්‍රකාශ කරන්න.') : isAdmin ? (isEnglish ? 'ERD-published calls and nomination progress will appear here.' : 'ERD ප්‍රකාශ කළ කැඳවීම් සහ නාමයෝජනා ප්‍රගතිය මෙහි පෙන්වනු ඇත.') : (isEnglish ? 'Calls sent to your workflow will appear here.' : 'ඔබට ලැබෙන කැඳවීම් මෙහි පෙන්වනු ඇත.')}</span>
          {isDepartmentHead && <ArrowRight size={17} />}
        </div>
      )}
    </div>
  );
}
