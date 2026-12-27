import { describe, expect, it } from 'vitest';
import { filterPartners, interestRate, istStamp, niceDay, niceTime, PARTNER_COLUMNS, partnerWorkbook, rangeText, reportFileName } from '../../src/lib/partnerReport.js';

const partner = (name, over = {}) => ({
  _id: name,
  name,
  email: `${name.toLowerCase()}@nivasa.local`,
  status: 'active',
  permissions: 3,
  lastLoginAt: '2026-12-27T04:30:00.000Z',
  joinedAt: '2026-12-01T04:30:00.000Z',
  visits: { today: 0, visited: 0, selfLogged: 0, fromAssigned: 0, assigned: 0, open: 0, overdue: 0, cancelled: 0, outcomes: { interested: 0, not_interested: 0, follow_up: 0, not_available: 0, other: 0 }, far: 0, avgDistanceM: null, lastVisitAt: null, lastSociety: null, lastOutcome: null },
  societies: { added: 0, approved: 0, pending: 0, rejected: 0 },
  vendors: { added: 0, kycApproved: 0 },
  earnings: { earnedPaise: 0, paidOutPaise: 0, balancePaise: 0, paidJobs: 0 },
  ...over,
});

describe('partner report helpers', () => {
  it('interest rate', () => {
    expect(interestRate(0, 0)).toBeNull();
    expect(interestRate(3, 1)).toBe(33);
  });
  it('India time stamp', () => {
    expect(istStamp('2026-12-27T04:30:00.000Z')).toBe('2026-12-27 10:00');
    expect(istStamp(null)).toBe('');
  });
  it('filter + sort', () => {
    const a = partner('Asha', { visits: { ...partner('x').visits, visited: 2 } });
    const b = partner('Bina', { status: 'disabled', visits: { ...partner('x').visits, visited: 5 } });
    const c = partner('Chetan');
    expect(filterPartners([a, b, c], { sort: 'visited' }).map((p) => p.name)).toEqual(['Bina', 'Asha', 'Chetan']);
    expect(filterPartners([a, b, c], { status: 'active', sort: 'name' }).map((p) => p.name)).toEqual(['Asha', 'Chetan']);
    expect(filterPartners([a, b, c], { q: 'BIN' }).map((p) => p.name)).toEqual(['Bina']);
  });
  it('friendly dates and period text', () => {
    expect(niceDay('2026-12-27')).toBe('27 Dec 2026');
    expect(niceTime('2026-12-27T08:35:00.000Z')).toBe('27 Dec 2026, 2:05 PM');
    expect(rangeText({ key: 'today', from: '2026-12-27', to: '2026-12-27' })).toBe('Today, 27 Dec 2026');
    expect(rangeText({ key: 'all', from: null, to: '2026-12-27' })).toBe('All time (up to 27 Dec 2026)');
    expect(rangeText({ key: '7d', from: '2026-12-21', to: '2026-12-27' })).toBe('21 Dec 2026 to 27 Dec 2026');
  });

  const text = (sheet) => sheet.data.flat().filter(Boolean).map((c) => (c && typeof c === 'object' ? c.value : c)).filter((v) => v !== null && v !== undefined).map(String);
  const header = (sheet) => sheet.data[2].map((c) => c.value);
  const data = {
    range: { key: 'today', from: '2026-12-27', to: '2026-12-27' },
    generatedAt: '2026-12-27T06:00:00.000Z',
    summary: { partners: 2, active: 2, disabled: 0, visitsToday: 2, partnersVisitingToday: 1, visited: 2, open: 1, overdue: 0, outcomes: { interested: 1, not_interested: 1, follow_up: 0, not_available: 0, other: 0 }, societiesAdded: 2, societiesApproved: 1, vendorsAdded: 0, earnedPaise: 12345 },
    partners: [
      partner('Bina'),
      partner('Asha', { phone: '9876543210', visits: { ...partner('x').visits, today: 2, visited: 2, outcomes: { interested: 1, not_interested: 1, follow_up: 0, not_available: 0, other: 0 } }, societies: { added: 2, approved: 1, pending: 1, rejected: 0 }, earnings: { earnedPaise: 12345, paidOutPaise: 0, balancePaise: 12345, paidJobs: 1 } }),
    ],
    visits: [
      { partner: 'Asha', partnerEmail: 'asha@nivasa.local', societyName: 'Reed Rose', status: 'visited', source: 'self', visitedAt: '2026-12-27T05:00:00.000Z', outcome: 'not_interested', note: '=SUM(1) he don’t have interest', distanceM: null, visitLat: 18.5204, visitLng: 73.8567, createdAt: '2026-12-27T05:00:00.000Z' },
      { partner: 'Asha', partnerEmail: 'asha@nivasa.local', societyName: 'Lotus Court', status: 'visited', source: 'assigned', assignedBy: 'Owner', visitedAt: '2026-12-27T06:00:00.000Z', outcome: 'interested', note: 'Wants a demo', distanceM: 640, visitLat: 18.5, visitLng: 73.8, createdAt: '2026-12-26T05:00:00.000Z' },
      { partner: 'Asha', societyName: 'Palm Grove', status: 'assigned', dueDate: '2026-12-30', assignedBy: 'Owner', createdAt: '2026-12-27T04:00:00.000Z' },
    ],
    registrations: [
      { partner: 'Asha', partnerEmail: 'asha@nivasa.local', societyName: 'Lotus Court', status: 'approved', email: 'office@lotus.in', phone: '9000000001', contactName: 'R. Mehta', contactDesignation: 'Secretary', contactEmail: 'mehta@lotus.in', contactPhone: '9000000002', address: 'FC Road, Pune, 411004', lat: 18.5, lng: 73.8, totalUnits: 120, createdAt: '2026-12-27T07:00:00.000Z' },
      { partner: 'Asha', societyName: 'Sun View', status: 'submitted', email: 'sun@view.in', createdAt: '2026-12-27T07:30:00.000Z' },
    ],
  };

  it('all-partner workbook: Summary, Partners (name, total leads, confirmed, registered first), Leads, Registered, Planned', () => {
    const sheets = partnerWorkbook(data);
    expect(sheets.map((x) => x.sheet)).toEqual(['Summary', 'Partners', 'Leads', 'Registered societies', 'Planned visits']);
    const sum = text(sheets[0]);
    expect(sum).toContain('NIVASA partner report — all partners');
    expect(sum.some((t) => t.startsWith('Period: Today, 27 Dec 2026'))).toBe(true);
    expect(sum).toEqual(expect.arrayContaining(['Total leads', 'Confirmed', 'Registered', 'What the words mean', 'Lead']));
    const partners = sheets[1];
    expect(header(partners).slice(0, 5)).toEqual(['#', 'Partner name', 'Total leads', 'Confirmed', 'Registered']);
    expect(header(partners).length).toBe(PARTNER_COLUMNS.length);
    expect(partners.columns.length).toBe(PARTNER_COLUMNS.length);
    expect(partners.data[3][1].value).toBe('Asha'); // most leads first
    expect(partners.data[3][2].value).toBe(2);
    expect(partners.data[3][3].value).toBe(1);
    const total = partners.data.at(-1);
    expect(total[1].value).toBe('Total');
    expect(total[2].value).toBe(2);
    expect(partners.data.every((r) => r.length === PARTNER_COLUMNS.length)).toBe(true);
    // Excel refuses a number format on an empty cell (Bina has no visits → no interest %).
    for (const sh of sheets) for (const c of sh.data.flat()) if (c && c.format) expect(typeof c.value).toBe('number');
    expect(partners.data[4][12].value).toBe('—');
    const leads = sheets[2];
    expect(leads.data[0][0].value).toBe('Leads — societies visited (2)');
    expect(text(leads)).toEqual(expect.arrayContaining(['Reed Rose', 'Lotus Court', 'Interested', 'Not interested', '=SUM(1) he don’t have interest', '18.520400, 73.856700', 'Open map', '640 m', 'Partner found it', 'Given by admin (Owner)']));
    const mapCell = leads.data.flat().find((c) => c?.value === 'Open map');
    expect(mapCell.formula).toBe('HYPERLINK("https://www.google.com/maps?q=18.5,73.8","Open map")');
    expect(leads.data.flat().some((c) => c?.formula?.includes('SUM'))).toBe(false); // a note is never a formula
    const regs = sheets[3];
    expect(regs.data[0][0].value).toBe('Registered societies (2) — 1 confirmed');
    expect(text(regs)).toEqual(expect.arrayContaining(['Confirmed', 'Waiting for approval', 'office@lotus.in', 'mehta@lotus.in', 'R. Mehta — Secretary', '9000000002']));
    expect(text(sheets[4])).toEqual(expect.arrayContaining(['Palm Grove', 'Planned (not visited yet)', '30 Dec 2026']));
  });

  it('one partner’s workbook: partner card, no Partners tab; empty tabs say so', () => {
    const one = data.partners[1];
    const sheets = partnerWorkbook({ ...data, visits: [], registrations: [] }, { one });
    expect(sheets.map((x) => x.sheet)).toEqual(['Summary', 'Leads', 'Registered societies', 'Planned visits']);
    const sum = text(sheets[0]);
    expect(sum).toEqual(expect.arrayContaining(['NIVASA partner report — Asha', '9876543210', 'asha@nivasa.local', 'Total leads', 'Confirmed', '₹123.45 not paid out yet']));
    expect(text(sheets[1])).toContain('Nothing here for this period.');
    expect(reportFileName(data, one)).toBe('nivasa-partner-asha-today-2026-12-27.xlsx');
    expect(reportFileName(data)).toBe('nivasa-partners-today-2026-12-27.xlsx');
    expect(reportFileName({ range: { key: 'all', to: '2026-12-27' } })).toBe('nivasa-partners-all-time-2026-12-27.xlsx');
    expect(reportFileName({ range: { key: 'custom', from: '2026-12-01', to: '2026-12-27' } })).toBe('nivasa-partners-2026-12-01_to_2026-12-27.xlsx');
  });
});
