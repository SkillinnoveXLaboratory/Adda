import { useEffect, useState } from 'react';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { useQuery } from '../lib/hooks.js';
import { formatDate, formatDateTime, formatINR, formatPhone, formatRelative, humanize } from '../lib/format.js';
import { noPermissionReason } from '../lib/roles.js';
import { isEmail, isIndianMobile, normalizePhone } from '../lib/validation.js';
import { Alert, Avatar, Badge, Button, ErrorState, KeyValue, Skeleton } from './ui.jsx';
import { Field, Input, Select, Textarea } from './Form.jsx';
import { Drawer, Modal } from './Modal.jsx';
import { PasswordFields, validatePasswords } from './PasswordFields.jsx';
import { useToast } from './Toast.jsx';

const TYPES = [
  ['owner', 'Owner'],
  ['tenant', 'Tenant'],
  ['family', 'Family member'],
];

/** Validates the edit form → { errors, body } with only the fields that changed (body null when invalid). */
export function residentEditPayload(v, user, residentType) {
  const errors = {};
  const name = String(v.name || '').trim();
  const email = String(v.email || '').trim().toLowerCase();
  const phone = normalizePhone(v.phone);
  if (name.length < 2 || name.length > 120) errors.name = 'Enter the full name (2–120 characters)';
  if (!email) errors.email = 'Enter an email address — the resident signs in with it';
  else if (!isEmail(email) || email.length > 200) errors.email = 'Enter a valid email address, e.g. name@example.com';
  if (!isIndianMobile(phone)) errors.phone = 'Enter a valid 10-digit Indian mobile number (it starts with 6, 7, 8 or 9)';
  if (Object.keys(errors).length) return { errors, body: null };
  const body = {};
  if (name !== (user?.name || '')) body.name = name;
  if (email !== (user?.email || '')) body.email = email;
  if (phone !== (user?.phone || '')) body.phone = phone;
  if (v.residentType !== residentType) body.residentType = v.residentType;
  return { errors, body };
}

function EditResidentModal({ detail, onClose, onSaved }) {
  const toast = useToast();
  const u = detail.user;
  const [v, setV] = useState({ name: u.name || '', email: u.email || '', phone: u.phone || '', residentType: detail.membership.residentType });
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => (setV((x) => ({ ...x, [k]: e.target.value })), setErrors((x) => (x[k] ? { ...x, [k]: undefined } : x)));
  const save = async () => {
    if (busy) return;
    const { errors: errs, body } = residentEditPayload(v, u, detail.membership.residentType);
    setErrors(errs);
    if (!body) return;
    if (!Object.keys(body).length) return onClose();
    setBusy(true);
    try {
      await api.patch(`/society/memberships/${detail.membership._id}/details`, body);
      toast.success(`${v.name.trim()}’s details saved. The resident was notified.`);
      onSaved();
    } catch (err) {
      if (err?.code === 'EMAIL_EXISTS') setErrors({ email: err.message });
      else if (err?.code === 'ACCOUNT_EXISTS') setErrors({ phone: err.message });
      else if (err?.details?.length) setErrors(Object.fromEntries(err.details.map((d) => [String(d.path || '').split('.')[0], d.message])));
      else toast.error(err?.message || 'Could not save the details.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      icon="fa-solid fa-user-pen"
      title="Edit resident"
      subtitle={`${[detail.membership.building?.name, detail.membership.flat?.number].filter(Boolean).join(' · ')}`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button icon="fa-regular fa-floppy-disk" loading={busy} onClick={save} data-testid="resident-edit-save">
            Save changes
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="resident-edit-form">
        <Field label="Full name" htmlFor="re-name" error={errors.name}>
          <Input id="re-name" name="name" value={v.name} onChange={set('name')} maxLength={120} autoComplete="off" invalid={Boolean(errors.name)} />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Email (used to sign in)" htmlFor="re-email" error={errors.email}>
            <Input id="re-email" name="email" type="email" value={v.email} onChange={set('email')} maxLength={200} placeholder="name@example.com" autoComplete="off" invalid={Boolean(errors.email)} />
          </Field>
          <Field label="Mobile number" htmlFor="re-phone" error={errors.phone}>
            <Input id="re-phone" name="phone" value={v.phone} onChange={set('phone')} inputMode="numeric" maxLength={14} placeholder="98765 43210" prefix="+91" autoComplete="off" invalid={Boolean(errors.phone)} />
          </Field>
        </div>
        <Field label="Resident type" htmlFor="re-type">
          <Select id="re-type" name="residentType" value={v.residentType} onChange={set('residentType')}>
            {TYPES.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </Select>
        </Field>
        {v.email.trim().toLowerCase() !== (u.email || '') && <Alert tone="warning">The resident will sign in to the app with the new email from now on. Tell them.</Alert>}
      </div>
    </Modal>
  );
}

function SetPasswordModal({ detail, onClose, onSaved }) {
  const toast = useToast();
  const [pw, setPw] = useState({ password: '', confirm: '', reason: '' });
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy) return;
    const errs = validatePasswords(pw.password, pw.confirm);
    if (pw.reason.trim().length < 3) errs.reason = 'Say why (at least 3 characters) — it goes to the audit log';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      await api.post(`/society/memberships/${detail.membership._id}/password`, { password: pw.password, reason: pw.reason.trim() });
      toast.success('New password set. The resident was signed out on all devices.');
      onSaved();
    } catch (err) {
      if (/password/i.test(err?.message || '')) setErrors({ password: err.message });
      else toast.error(err?.message || 'Could not set the password.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      icon="fa-solid fa-key"
      title={`Set a new password for ${detail.user.name || 'the resident'}`}
      subtitle="Passwords are stored encrypted (one-way), so nobody — not even the society or NIVASA — can see the old one."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button icon="fa-solid fa-key" loading={busy} onClick={save} data-testid="resident-password-save">
            Set password
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="resident-password-form">
        <PasswordFields password={pw.password} confirm={pw.confirm} onPassword={(x) => (setPw((p) => ({ ...p, password: x })), setErrors({}))} onConfirm={(x) => (setPw((p) => ({ ...p, confirm: x })), setErrors({}))} errors={errors} />
        <Field label="Reason (audit log)" htmlFor="rp-reason" error={errors.reason}>
          <Textarea id="rp-reason" name="reason" rows={2} maxLength={500} value={pw.reason} onChange={(e) => (setPw((p) => ({ ...p, reason: e.target.value })), setErrors({}))} placeholder="e.g. Resident forgot the password and asked at the office" />
        </Field>
        <Alert tone="info">The resident is signed out on every phone and told to collect the new password from the society office. Share it with them in person, then ask them to change it in the app.</Alert>
      </div>
    </Modal>
  );
}

/**
 * Full resident record (GET /society/memberships/:id): account, flat, other flats here, dues and complaints.
 * Edit details (members) and Set new password (society admin only). Passwords are never shown — they are hashed.
 */
export function ResidentDrawer({ membershipId, onClose, onChanged }) {
  const { can, role } = useAuth();
  const q = useQuery(() => (membershipId ? api.get(`/society/memberships/${membershipId}`) : Promise.resolve(null)), [membershipId]);
  const [modal, setModal] = useState(null); // 'edit' | 'password'
  useEffect(() => setModal(null), [membershipId]);
  const d = q.data;
  const canEdit = can('members');
  const canPassword = can('society.manage');
  const blocked = d?.editBlocked || null;
  const saved = () => (setModal(null), q.reload(), onChanged?.());
  const m = d?.membership;
  const u = d?.user;
  return (
    <Drawer
      open={Boolean(membershipId)}
      onClose={onClose}
      title={u?.name || 'Resident'}
      subtitle={m ? `${[m.building?.name, m.flat?.number].filter(Boolean).join(' · ')} · ${humanize(m.residentType)}` : ''}
      footer={
        d && (
          <div className="flex w-full flex-wrap justify-end gap-2">
            <Button variant="outline" icon="fa-solid fa-key" disabledReason={blocked || (canPassword ? null : 'Only the society admin can set a resident’s password')} onClick={() => setModal('password')} data-testid="resident-password-open">
              Set new password
            </Button>
            <Button icon="fa-solid fa-user-pen" disabledReason={blocked || (canEdit ? null : noPermissionReason(role))} onClick={() => setModal('edit')} data-testid="resident-edit-open">
              Edit details
            </Button>
          </div>
        )
      }
    >
      {q.loading && !d ? (
        <div className="space-y-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-5 w-full" />
          ))}
        </div>
      ) : q.error && !d ? (
        <ErrorState error={q.error} onRetry={q.reload} compact />
      ) : d ? (
        <div className="space-y-5" data-testid="resident-detail">
          <div className="flex items-center gap-3">
            <Avatar name={u?.name} size="lg" />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-gray-800">{u?.name || 'Unnamed resident'}</p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                <Badge status={m.status} />
                <Badge tone={m.residentType === 'owner' ? 'purple' : m.residentType === 'tenant' ? 'info' : 'neutral'}>{humanize(m.residentType)}</Badge>
                {u?.status === 'disabled' && <Badge tone="danger">Account disabled</Badge>}
              </div>
            </div>
          </div>
          {blocked && <Alert tone="info">{blocked}</Alert>}

          <section>
            <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-gray-400">Account</p>
            <KeyValue
              items={[
                ['Mobile', u?.phone ? <a key="p" className="link font-mono" href={`tel:+91${u.phone}`}>{formatPhone(u.phone)}</a> : 'Not set'],
                ['Email (sign-in)', u?.email ? <a key="e" className="link break-all" href={`mailto:${u.email}`}>{u.email}</a> : <span key="e" className="text-amber-600">Not set — the resident can’t sign in to the new app until one is added</span>],
                ['City', u?.city],
                ['Password', <span key="pw" className="text-gray-500">Hidden (stored encrypted){u?.passwordChangedAt ? ` · changed ${formatRelative(u.passwordChangedAt)}` : ''}</span>],
                ['Joined NIVASA', u?.createdAt ? formatDate(u.createdAt) : null],
                ['Last sign-in', u?.lastLoginAt ? formatRelative(u.lastLoginAt) : 'Never'],
              ]}
            />
          </section>

          <section>
            <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-gray-400">Membership</p>
            <KeyValue
              items={[
                ['Building', m.building?.name],
                ['Flat', m.flat?.number ? `${m.flat.number}${m.flat.floor !== undefined && m.flat.floor !== null ? ` · floor ${m.flat.floor}` : ''}` : null],
                ['Requested', formatDateTime(m.createdAt)],
                ['Decided', m.decidedAt ? `${formatDateTime(m.decidedAt)}${m.decidedBy ? ` by ${m.decidedBy}` : ''}` : '—'],
                ['Resident’s note', m.note],
                ['Reason', m.decisionReason],
              ]}
            />
            {d.otherFlats.length > 0 && (
              <p className="mt-3 text-[11px] text-gray-500">
                Also in this society: {d.otherFlats.map((o) => `${[o.building, o.flat].filter(Boolean).join(' ')} (${humanize(o.residentType)}, ${humanize(o.status)})`).join(' · ')}
              </p>
            )}
          </section>

          <section>
            <p className="mb-2 text-[10px] font-bold uppercase tracking-wider text-gray-400">In this society</p>
            <KeyValue
              items={[
                ['Unpaid invoices (this flat)', d.activity.unpaidInvoices ? `${d.activity.unpaidInvoices} · ${formatINR(d.activity.duePaise)} due` : 'None'],
                ['Complaints raised', String(d.activity.complaints)],
              ]}
            />
          </section>
        </div>
      ) : null}
      {modal === 'edit' && d && <EditResidentModal detail={d} onClose={() => setModal(null)} onSaved={saved} />}
      {modal === 'password' && d && <SetPasswordModal detail={d} onClose={() => setModal(null)} onSaved={saved} />}
    </Drawer>
  );
}
