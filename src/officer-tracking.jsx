import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, Clock, FileText, Search, User } from 'lucide-react';

const documentLabels = {
  passportImage: 'Passport copy',
  invitationLetter: 'Invitation / training programme',
  institutionLetter: 'Head of institution letter',
  requestLetter: 'Applicant request letter',
  otherDocuments: 'Other supporting documents',
  appendix8: 'Appendix 8 agreement',
  appendix15: 'Appendix 15 bond',
  erdForm2Attachment: 'ERD Form 2 attachment',
};

function isErdFormComplete(details = {}) {
  const form = details.erdForm2 || {};
  return Boolean(
    form.programTitle &&
    form.programCode &&
    form.programDuration &&
    form.ministry &&
    form.agency &&
    form.nomineeName &&
    form.emergencyContactName &&
    form.academicQualifications?.some((item) => item.qualification || item.institution)
  );
}

function getChecklist(request) {
  const details = request.details || {};
  const documents = details.documents || {};
  const official = request.leave_type === 'Official duty' || details.leaveType === 'Official duty';
  return [
    { label: 'General 126', status: 'Available' },
    { label: 'Appendix 16', status: official ? 'Available' : 'Not applicable' },
    {
      label: 'ERD Form 2',
      status: details.erdNomination ? (isErdFormComplete(details) ? 'Complete' : 'Incomplete') : 'Not applicable',
    },
    {
      label: 'Appendix 8 agreement',
      status: details.studyLeaveAgreementRequired ? (documents.appendix8 ? 'Uploaded' : 'Missing') : (documents.appendix8 ? 'Uploaded' : 'Not applicable'),
    },
    {
      label: 'Appendix 15 bond',
      status: details.studyLeaveAgreementRequired ? (documents.appendix15 ? 'Uploaded' : 'Missing') : (documents.appendix15 ? 'Uploaded' : 'Not applicable'),
    },
    ...Object.entries(documentLabels)
      .filter(([key]) => !['appendix8', 'appendix15'].includes(key))
      .map(([key, label]) => ({ label, status: documents[key] ? 'Uploaded' : 'Not provided' })),
  ];
}

function Timeline({ request }) {
  return (
    <ol className="officer-tracking-timeline">
      <li>
        <span className="done"><CheckCircle2 size={14} /></span>
        <div><strong>Application submitted</strong><small>{request.created_at?.slice(0, 10) || '—'}</small></div>
      </li>
      {(request.approvals || []).map((approval) => (
        <li key={approval.id}>
          <span className={approval.decision === 'approve' || approval.decision.includes('forward') ? 'done' : 'pending'}>
            {approval.decision === 'approve' || approval.decision.includes('forward') ? <CheckCircle2 size={14} /> : <Clock size={14} />}
          </span>
          <div>
            <strong>{approval.approver_name} · {approval.decision.toUpperCase().replaceAll('_', ' ')}</strong>
            <small>{approval.note || approval.created_at?.slice(0, 10) || '—'}</small>
          </div>
        </li>
      ))}
    </ol>
  );
}

export default function OfficerTrackingDashboard({ requests = [], language = 'en', onOpenRequest }) {
  const [query, setQuery] = useState('');
  const [selectedOfficerId, setSelectedOfficerId] = useState('');
  const officers = useMemo(() => {
    const grouped = new Map();
    requests.forEach((request) => {
      const key = String(request.applicant_id);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(request);
    });
    return [...grouped.entries()].map(([id, applications]) => ({
      id,
      name: applications[0].applicant_name || applications[0].details?.fullName || 'Officer',
      department: applications[0].department_name || applications[0].details?.department || '—',
      applications,
    })).sort((a, b) => a.name.localeCompare(b.name));
  }, [requests]);

  const filteredOfficers = officers.filter((officer) =>
    `${officer.name} ${officer.department}`.toLowerCase().includes(query.toLowerCase())
  );
  const selectedOfficer = officers.find((officer) => officer.id === selectedOfficerId) || filteredOfficers[0] || officers[0];
  const latestRequest = selectedOfficer?.applications[0];
  const details = latestRequest?.details || {};
  const si = language === 'si';

  useEffect(() => {
    if (selectedOfficer && selectedOfficerId !== selectedOfficer.id) setSelectedOfficerId(selectedOfficer.id);
  }, [selectedOfficer, selectedOfficerId]);

  return (
    <div className="officer-tracking">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{si ? 'නිලධාරී නිරීක්ෂණය' : 'OFFICER CASE MANAGEMENT'}</div>
          <h1>{si ? 'නිලධාරී පැතිකඩ සහ ගමන් ඉතිහාසය' : 'Officer Tracking Profiles'}</h1>
          <p>{si ? 'අයදුම්පත්, ලේඛන පිරික්සුම් ලැයිස්තුව සහ අනුමැති ප්‍රගතිය බලන්න.' : 'Review each officer’s applications, document checklist, and approval timeline.'}</p>
        </div>
        <div className="officer-tracking-total"><User size={16} /> {officers.length} {si ? 'නිලධාරීන්' : 'officers'}</div>
      </div>

      <div className="officer-tracking-layout">
        <aside className="panel-card officer-tracking-list">
          <label className="officer-tracking-search">
            <Search size={16} />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={si ? 'නිලධාරියෙකු සොයන්න' : 'Search officers or departments'} />
          </label>
          {filteredOfficers.map((officer) => (
            <button
              type="button"
              key={officer.id}
              className={`officer-tracking-person ${selectedOfficer?.id === officer.id ? 'selected' : ''}`}
              onClick={() => setSelectedOfficerId(officer.id)}
            >
              <span className="officer-tracking-avatar">{officer.name.split(/\s+/).map((part) => part[0]).slice(0, 2).join('').toUpperCase()}</span>
              <span className="officer-tracking-person-copy">
                <strong>{officer.name}</strong>
                <small>{officer.department}</small>
                <small>{officer.applications.length} {si ? 'අයදුම්පත්' : 'application(s)'}</small>
              </span>
            </button>
          ))}
          {filteredOfficers.length === 0 && <div className="empty-state">{si ? 'නිලධාරීන් හමු නොවීය.' : 'No officers found.'}</div>}
        </aside>

        {selectedOfficer && latestRequest ? (
          <div className="officer-tracking-profile">
            <section className="panel-card officer-tracking-identity">
              <div className="officer-tracking-identity-icon"><User size={22} /></div>
              <div>
                <div className="eyebrow">{si ? 'නිලධාරී පැතිකඩ' : 'OFFICER PROFILE'}</div>
                <h2>{details.salutation ? `${details.salutation} ` : ''}{details.fullName || selectedOfficer.name}</h2>
                <p>{details.designation || '—'} · {details.department || selectedOfficer.department}</p>
              </div>
              <div className="officer-tracking-profile-facts">
                <span><strong>{si ? 'සේවය' : 'Service'}</strong>{details.service || '—'}</span>
                <span><strong>{si ? 'ජා.හැ.අ.' : 'NIC'}</strong>{details.nic || '—'}</span>
                <span><strong>{si ? 'අමාත්‍යාංශය' : 'Ministry'}</strong>{details.ministry || '—'}</span>
                <span><strong>{si ? 'පළමු පත්වීම' : 'First appointment'}</strong>{details.firstAppointmentDate || '—'}</span>
              </div>
            </section>

            {selectedOfficer.applications.map((request) => (
              <section className="panel-card officer-tracking-case" key={request.id}>
                <div className="officer-tracking-case-heading">
                  <div>
                    <div className="eyebrow">FV-{String(request.id).padStart(4, '0')} · {request.leave_type}</div>
                    <h3>{request.destination} <span>· {request.start_date} – {request.end_date}</span></h3>
                    <p>{request.purpose}</p>
                  </div>
                  <div className="officer-tracking-case-actions">
                    <span className="status-badge">{request.status}</span>
                    <button type="button" className="secondary-button" onClick={() => onOpenRequest?.(request)}>
                      <FileText size={14} /> {si ? 'සම්පූර්ණ විස්තර' : 'Full application'} <ArrowRight size={14} />
                    </button>
                  </div>
                </div>

                <div className="officer-tracking-case-grid">
                  <div>
                    <h4>{si ? 'ලේඛන පිරික්සුම් ලැයිස්තුව' : 'Document checklist'}</h4>
                    <ul className="officer-tracking-checklist">
                      {getChecklist(request).map((item) => (
                        <li key={item.label}>
                          <span className={['Available', 'Complete', 'Uploaded'].includes(item.status) ? 'check-status complete' : 'check-status'}>
                            {item.status}
                          </span>
                          <span>{item.label}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <h4>{si ? 'අනුමැති කාලරේඛාව' : 'Approval timeline'}</h4>
                    <Timeline request={request} />
                  </div>
                </div>
              </section>
            ))}
          </div>
        ) : (
          <section className="panel-card officer-tracking-empty">
            <FileText size={28} />
            <h2>{si ? 'අයදුම්පත් නොමැත' : 'No applications in scope'}</h2>
            <p>{si ? 'මෙම නිරීක්ෂණ පරාසය තුළ අයදුම්පත් ඉදිරිපත් කළ පසු නිලධාරීන් මෙහි පෙන්වනු ඇත.' : 'Officers with applications in your tracking scope will appear here.'}</p>
          </section>
        )}
      </div>
    </div>
  );
}
