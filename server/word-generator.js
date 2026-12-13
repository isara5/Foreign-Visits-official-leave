import JSZip from 'jszip';

function xmlEscape(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function paragraph(text = '', style = 'Normal') {
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>`;
}

function buildLetterContent(request) {
  const details = request.details || {};
  const reference = `FV-${String(request.id).padStart(4, '0')}`;
  const ministryName = details.ministry || details.departmentHeadEndorsement?.ministryName || '';
  const isOfficial = request.leave_type === 'Official duty' || details.leaveType === 'Official duty';
  const uploads = details.documents || {};
  const attachments = [
    'General 126',
    ...(isOfficial ? ['Appendix 16'] : []),
    ...(details.erdNomination ? ['ERD Form 2 nominee information'] : []),
    ...(details.studyLeaveAgreementRequired ? ['Appendix 8 agreement', 'Appendix 15 bond'] : []),
    ...Object.entries(uploads)
      .filter(([, file]) => Boolean(file))
      .map(([key]) => ({
        passportImage: 'Passport copy',
        invitationLetter: 'Invitation / training programme',
        institutionLetter: 'Head of institution letter',
        requestLetter: 'Applicant request letter',
        otherDocuments: 'Other supporting document',
        erdForm2Attachment: 'ERD Form 2 attachment',
        appendix8: 'Appendix 8 agreement',
        appendix15: 'Appendix 15 bond',
      }[key] || key)),
  ];

  const lines = [
    ['DEMOCRATIC SOCIALIST REPUBLIC OF SRI LANKA', 'Title'],
    [ministryName || 'Ministry not specified', 'Subtitle'],
    ['FOREIGN LEAVE / TRAINING NOMINATION — EDITABLE DRAFT', 'Heading1'],
    [`Reference: ${reference}`, 'Normal'],
    [`Date: ${new Date().toISOString().slice(0, 10)}`, 'Normal'],
    ['', 'Normal'],
    [`To: The Secretary${ministryName ? `, ${ministryName}` : ''}`, 'Normal'],
    ['Subject: Foreign travel / leave application and supporting documents', 'Normal'],
    ['', 'Normal'],
    ['Please review the following officer’s application and the listed supporting documents. This editable draft must be checked and completed by the responsible office before issue.', 'Normal'],
    ['', 'Normal'],
    ['OFFICER AND APPLICATION DETAILS', 'Heading1'],
    [`Officer: ${details.salutation ? `${details.salutation} ` : ''}${details.fullName || request.applicant_name || '—'}`, 'Normal'],
    [`Designation: ${details.designation || '—'}`, 'Normal'],
    [`Department / Institution: ${request.department_name || details.department || '—'}`, 'Normal'],
    [`Service / Grade: ${details.service || '—'}${details.grade ? ` / ${details.grade}` : ''}`, 'Normal'],
    [`NIC: ${details.nic || '—'}`, 'Normal'],
    [`Destination: ${request.destination || details.destination || '—'}`, 'Normal'],
    [`Purpose: ${request.purpose || details.purpose || '—'}`, 'Normal'],
    [`Travel period: ${request.start_date || '—'} to ${request.end_date || '—'}`, 'Normal'],
    [`Request category: ${request.leave_type || '—'}`, 'Normal'],
    [`ERD programme: ${details.erdNomination ? (details.erdForm2?.programTitle || 'ERD Form 2 nomination') : 'Not an ERD nomination'}`, 'Normal'],
    ['', 'Normal'],
    ['DOCUMENT CHECKLIST', 'Heading1'],
    ...attachments.map((name) => [`☐ ${name}`, 'Normal']),
    ['', 'Normal'],
    ['Prepared by: ______________________________', 'Normal'],
    ['Designation: ______________________________', 'Normal'],
    ['Signature: _________________________________     Date: ______________', 'Normal'],
    ['', 'Normal'],
    ['Approving officer: __________________________', 'Normal'],
    ['Signature / official seal: _____________________     Date: ______________', 'Normal'],
  ];

  return lines.map(([text, style]) => paragraph(text, style)).join('');
}

export async function generateCoveringLetterDocx(request) {
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
${buildLetterContent(request)}
<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr>
</w:body></w:document>`;
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`);
  zip.file('_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`);
  zip.file('word/document.xml', documentXml);
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`);
  zip.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:spacing w:before="180" w:after="80"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>
</w:styles>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
