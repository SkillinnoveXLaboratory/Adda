import { describe, expect, it } from 'vitest';
import { residentEditPayload } from '../../src/components/ResidentDrawer.jsx';

const user = { name: 'Rahul Verma', email: 'rahul@example.com', phone: '9876543210' };

describe('residentEditPayload', () => {
  it('sends only what changed, normalised', () => {
    const { errors, body } = residentEditPayload({ name: ' Rahul K Verma ', email: ' Rahul@Example.com ', phone: '+91 98765 43210', residentType: 'tenant' }, user, 'owner');
    expect(errors).toEqual({});
    expect(body).toEqual({ name: 'Rahul K Verma', residentType: 'tenant' });
  });
  it('no changes → empty body', () => {
    expect(residentEditPayload({ ...user, residentType: 'owner' }, user, 'owner').body).toEqual({});
  });
  it('specific errors for name, email and mobile', () => {
    const { errors, body } = residentEditPayload({ name: 'R', email: 'rahul@', phone: '12345', residentType: 'owner' }, user, 'owner');
    expect(body).toBeNull();
    expect(errors.name).toMatch(/2–120/);
    expect(errors.email).toMatch(/valid email/);
    expect(errors.phone).toMatch(/10-digit/);
    expect(residentEditPayload({ name: 'Rahul', email: '', phone: '9876543210', residentType: 'owner' }, user, 'owner').errors.email).toMatch(/signs in/);
  });
});
