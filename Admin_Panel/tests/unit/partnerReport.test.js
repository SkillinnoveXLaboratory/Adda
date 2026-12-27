import { describe, expect, it } from 'vitest';
import { csvCell, filterPartners, interestRate, istStamp, PARTNER_COLUMNS, partnerReportCsv, reportFileName } from '../../src/lib/partnerReport.js';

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
  it('csv cells: quotes, commas, newlines, formula text', () => {
    expect(csvCell('Reed, Rose')).toBe('"Reed, Rose"');
    expect(csvCell('He said "no"')).toBe('"He said ""no"""');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(null)).toBe('');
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
  it('full report: summary, one row per partner with every column, then visits', () => {
    const data = {
      range: { key: 'today', from: '2026-12-27', to: '2026-12-27' },
      generatedAt: '2026-12-27T06:00:00.000Z',
      summary: { partners: 1, active: 1, visitsToday: 1, partnersVisitingToday: 1, visited: 1, open: 0, overdue: 0, outcomes: { interested: 0, not_interested: 1, follow_up: 0, not_available: 0, other: 0 }, societiesAdded: 0, vendorsAdded: 0, earnedPaise: 12345 },
      partners: [partner('Asha', { earnings: { earnedPaise: 12345, paidOutPaise: 0, balancePaise: 12345, paidJobs: 1 } })],
      visits: [{ partner: 'Asha', partnerEmail: 'asha@nivasa.local', societyName: 'Reed Rose', status: 'visited', source: 'self', visitedAt: '2026-12-27T05:00:00.000Z', outcome: 'not_interested', note: 'He don’t have interest, call later', distanceM: 12, createdAt: '2026-12-27T05:00:00.000Z' }],
    };
    const csv = partnerReportCsv(data);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('NIVASA partner report');
    expect(lines[1]).toBe('Range,2026-12-27');
    expect(csv).toContain('Partner earnings all time (₹),123.45');
    const header = lines.find((l) => l.startsWith('Partner,Email,'));
    expect(header.split(',').length).toBe(PARTNER_COLUMNS.length);
    expect(csv).toContain('Visits (1)');
    expect(csv).toContain('"He don’t have interest, call later"');
    expect(csv).toContain('Logged on the spot');
    expect(reportFileName(data)).toBe('nivasa-partners-today-2026-12-27.csv');
    expect(reportFileName({ range: { key: 'all', to: '2026-12-27' } })).toBe('nivasa-partners-all-time-2026-12-27.csv');
  });
});
