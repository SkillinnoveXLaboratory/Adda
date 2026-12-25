import { useState } from 'react';
import { api, mediaHref } from '../lib/api.js';
import { useAction, useQuery } from '../lib/hooks.js';
import { formatDateTime, humanize } from '../lib/format.js';
import { CF_LINES_OF_BUSINESS, lineOfBusinessLabel, serverErrors } from '../lib/vendorOnboarding.js';
import { kycForm, kycFormErrors, kycFormPayload, PAYOUT_STATUS, SOCIETY_KYC_DOCS } from '../lib/societyPayout.js';
import { focusFirstError } from '../lib/validation.js';
import { Alert, Badge, Button, Card, KeyValue, Skeleton } from './ui.jsx';
import { Field, Input, Select } from './Form.jsx';
import { Modal } from './Modal.jsx';
import { UploadTile } from './UploadTile.jsx';
import { useToast } from './Toast.jsx';

/**
 * Society payout account (skills/society-payouts): the society's own Cashfree Easy Split vendor, so member dues and
 * facility fees go straight to the society's bank with no NIVASA commission.
 * GET/PUT /platform/societies/:id/payout-kyc (societies.view / .manage — owner or Partner);
 * POST /platform/societies/:id/payout (owner only) creates / refreshes the Cashfree account.
 */
export function SocietyPayoutCard({ societyId, canManage, onChanged }) {
  const toast = useToast();
  const q = useQuery(() => api.get(`/platform/societies/${societyId}/payout-kyc`), [societyId]);
  const [editing, setEditing] = useState(false);
  const d = q.data;
  const [sync, syncing] = useAction(() => api.post(`/platform/societies/${societyId}/payout`), {
    toast,
    success: (r) => (r?.payout?.status === 'active' ? 'Active — members now pay straight into the society’s bank' : `Payout account: ${(PAYOUT_STATUS[r?.payout?.status]?.[0] || 'updated').toLowerCase()}`),
    onDone: () => (q.reload(), onChanged?.()),
  });
  const k = d?.kyc;
  const po = d?.payout;
  const [label, tone] = PAYOUT_STATUS[po?.status] || [humanize(po?.status || ''), 'neutral'];
  const blocked = !po?.available ? 'Cashfree is not configured on the server' : k?.status === 'not_submitted' ? 'Save the payout KYC first' : null;
  return (
    <Card
      title="Society payout account (Cashfree)"
      actions={
        d && (
          <div className="flex flex-wrap gap-2">
            {canManage && (
              <Button size="xs" variant="ghost" icon="fa-solid fa-pen" onClick={() => setEditing(true)} data-testid="society-kyc-open">
                {k?.status === 'not_submitted' ? 'Add KYC details' : 'Edit KYC details'}
              </Button>
            )}
            {d.canSync && (
              <Button size="xs" variant="outline" icon="fa-solid fa-rotate-right" loading={syncing} disabledReason={blocked} onClick={() => sync()} data-testid="society-payout-sync">
                Create / refresh
              </Button>
            )}
          </div>
        )
      }
    >
      {q.loading && !d ? (
        <Skeleton className="h-24" />
      ) : q.error ? (
        <Alert tone="danger">{q.error.message || 'Could not load the payout account.'}</Alert>
      ) : (
        <div data-testid="society-payout">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Badge tone={tone}>{label}</Badge>
            <Badge status={k.status === 'not_submitted' ? 'draft' : k.status}>{k.status === 'not_submitted' ? 'KYC not added' : `KYC ${humanize(k.status).toLowerCase()}`}</Badge>
            <Badge tone="success">0% commission</Badge>
          </div>
          {!po.available && <Alert tone="warning" className="mb-3">Cashfree is not configured on the server, so the society’s payout account can’t be created yet.</Alert>}
          {k.status === 'not_submitted' ? (
            <p className="text-xs leading-relaxed text-gray-600">Add the society’s PAN, the authorised signatory’s Aadhaar, the society bank account and business details. Then Cashfree verifies them and member payments go straight to the society’s bank.</p>
          ) : (
            <KeyValue
              items={[
                ['Registered name', k.legalName],
                ['Type', k.accountType === 'individual' ? 'Individual' : 'Business'],
                ['Line of business', lineOfBusinessLabel(k.lineOfBusiness)],
                ['GSTIN', k.gstin ? <span key="g" className="font-mono">{k.gstin}</span> : 'Not given'],
                ['PAN', <span key="p" className="font-mono">{k.pan}</span>],
                ['Aadhaar', <span key="a" className="font-mono">{k.aadhaar}</span>],
                ['Bank account', <span key="b" className="font-mono">{`${k.bankAccount} · ${k.bankIfsc}`}</span>],
                ['Account holder', k.bankAccountHolder],
                ['Contact', [k.contactName, k.contactPhone, k.contactEmail].filter(Boolean).join(' · ')],
                ['Saved', [k.submittedAt && formatDateTime(k.submittedAt), k.submittedBy].filter(Boolean).join(' by ')],
                po.cfVendorId && ['Cashfree vendor id', <span key="cf" className="font-mono">{po.cfVendorId}</span>],
                po.message && ['Cashfree says', po.message],
                ['Members pay to', d.payments.onlineEnabled ? (d.payments.settlementMode === 'cashfree_split' ? <span key="m" className="font-mono">{d.payments.linkedAccountId}</span> : humanize(d.payments.settlementMode)) : 'Online payment off'],
              ]}
            />
          )}
          {k.status !== 'not_submitted' && (
            <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
              {SOCIETY_KYC_DOCS.map(([key, l]) =>
                k.documents?.[key]?.url ? (
                  <a key={key} href={mediaHref(k.documents[key].url)} target="_blank" rel="noreferrer" className="link">
                    {l}
                  </a>
                ) : null,
              )}
            </div>
          )}
          <p className="mt-3 text-[11px] leading-relaxed text-brand-muted">
            When Cashfree marks the account <b>active</b>, online collection switches on with this account: invoices and facility fees are split 100% to the society’s bank — NIVASA takes no commission. Only the PAN card is sent to Cashfree; Aadhaar stays with NIVASA.
            {!d.canSync && ' The platform owner creates and refreshes the Cashfree account.'}
          </p>
        </div>
      )}
      {editing && d && <SocietyKycModal societyId={societyId} data={d} onClose={() => setEditing(false)} onSaved={() => (setEditing(false), q.reload(), onChanged?.())} />}
    </Card>
  );
}

/** Enter / edit the society's payout KYC. Mounted only while open, so typed PAN / Aadhaar / account are dropped on close. */
function SocietyKycModal({ societyId, data, onClose, onSaved }) {
  const toast = useToast();
  const saved = data.kyc;
  const [f, setF] = useState(() => kycForm(saved, data.society, mediaHref));
  const [errors, setErrors] = useState({});
  const [general, setGeneral] = useState(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const set = (k, v) => {
    setF((x) => ({ ...x, [k]: v }));
    setErrors((e) => ({ ...e, [k]: undefined, documents: undefined }));
  };
  const save = async () => {
    if (busy || uploading) return;
    const e = kycFormErrors(f, saved);
    setErrors(e);
    if (Object.keys(e).length) return focusFirstError(e);
    setBusy(true);
    setGeneral(null);
    try {
      await api.put(`/platform/societies/${societyId}/payout-kyc`, kycFormPayload(f));
      toast.success('Society payout KYC saved');
      onSaved();
    } catch (err) {
      const { fields, general: msg } = serverErrors(err);
      setErrors(fields);
      setGeneral(msg || (Object.keys(fields).length ? null : err.message));
    } finally {
      setBusy(false);
    }
  };
  const text = (key, label, props = {}) => (
    <Field label={label} required={props.required} hint={props.hint} htmlFor={`sk-${key}`} error={errors[key]}>
      <Input id={`sk-${key}`} name={key} value={f[key]} invalid={Boolean(errors[key])} autoComplete="off" onChange={(e) => set(key, props.transform ? props.transform(e.target.value) : e.target.value)} data-testid={`sk-${key}`} maxLength={props.maxLength} placeholder={props.placeholder} className={props.mono ? 'font-mono' : undefined} inputMode={props.inputMode} />
    </Field>
  );
  const upper = (v) => v.toUpperCase().replace(/[^A-Z0-9]/g, '');
  const digits = (v) => v.replace(/[^\d\s]/g, '');
  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="lg"
      icon="fa-solid fa-building-columns"
      title="Society payout KYC"
      subtitle="Where member payments settle. Cashfree verifies these details; NIVASA keeps no commission."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button icon="fa-regular fa-floppy-disk" loading={busy} disabledReason={uploading ? 'Wait for the upload to finish' : null} onClick={save} data-testid="sk-save">
            Save KYC
          </Button>
        </>
      }
    >
      {general && (
        <Alert tone="danger" className="mb-4" title="Not saved">
          {general}
        </Alert>
      )}
      <div className="space-y-5">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {text('legalName', 'Registered name (as on PAN)', { required: true, maxLength: 120 })}
          <Field label="Account type" required htmlFor="sk-accountType" error={errors.accountType}>
            <Select id="sk-accountType" value={f.accountType} onChange={(e) => set('accountType', e.target.value)} data-testid="sk-accountType">
              <option value="business">Business (registered society / association)</option>
              <option value="individual">Individual</option>
            </Select>
          </Field>
          <Field label="Line of business" required htmlFor="sk-lob" error={errors.lineOfBusiness}>
            <Select id="sk-lob" value={f.lineOfBusiness} onChange={(e) => set('lineOfBusiness', e.target.value)} invalid={Boolean(errors.lineOfBusiness)} data-testid="sk-lob">
              {CF_LINES_OF_BUSINESS.map((v) => (
                <option key={v} value={v}>
                  {lineOfBusinessLabel(v)}
                </option>
              ))}
            </Select>
          </Field>
          {text('gstin', 'GSTIN', { hint: 'Optional · must belong to the society’s PAN', maxLength: 15, mono: true, transform: upper, placeholder: '27AAACS1234R1Z5' })}
          {text('pan', 'Society PAN', { required: !saved.pan, hint: saved.pan ? `Saved ${saved.pan} — leave empty to keep` : undefined, maxLength: 10, mono: true, transform: upper, placeholder: 'AAACS1234R' })}
          {text('aadhaar', 'Aadhaar (authorised signatory)', { required: !saved.aadhaar, hint: saved.aadhaar ? `Saved ${saved.aadhaar} — leave empty to keep` : 'Stays with NIVASA, not sent to Cashfree', maxLength: 14, mono: true, transform: digits, inputMode: 'numeric' })}
        </div>
        <div className="grid grid-cols-1 gap-4 border-t border-gray-100 pt-5 sm:grid-cols-2">
          {text('bankAccountHolder', 'Account holder name', { required: true, hint: 'Exactly as the bank has it — Cashfree checks it', maxLength: 120 })}
          {text('bankIfsc', 'IFSC', { required: true, maxLength: 11, mono: true, transform: upper, placeholder: 'HDFC0001234' })}
          {text('bankAccountNumber', 'Account number', { required: !saved.bankAccount, hint: saved.bankAccount ? `Saved ${saved.bankAccount} — leave empty to keep` : undefined, maxLength: 22, mono: true, transform: digits, inputMode: 'numeric' })}
          {f.bankAccountNumber.trim() ? text('bankAccountConfirm', 'Re-enter account number', { required: true, maxLength: 22, mono: true, transform: digits, inputMode: 'numeric' }) : text('bankName', 'Bank name', { maxLength: 120 })}
          {f.bankAccountNumber.trim() && text('bankName', 'Bank name', { maxLength: 120 })}
        </div>
        <div className="grid grid-cols-1 gap-4 border-t border-gray-100 pt-5 sm:grid-cols-2">
          {text('contactName', 'Contact person', { required: true, hint: 'Secretary / treasurer', maxLength: 120 })}
          {text('contactPhone', 'Contact mobile', { required: true, maxLength: 14, transform: digits, inputMode: 'tel' })}
          {text('contactEmail', 'Contact email', { required: true, hint: 'Cashfree sends account updates here', maxLength: 200 })}
          {text('city', 'City', { maxLength: 80 })}
          <div className="sm:col-span-2">{text('address', 'Registered address', { maxLength: 300 })}</div>
        </div>
        <div className="border-t border-gray-100 pt-5">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            {SOCIETY_KYC_DOCS.map(([key, l]) => (
              <UploadTile key={key} name={key} label={l} purpose="society_kyc" endpoint="/platform/societies/uploads" value={f[key]} onChange={(x) => set(key, x)} error={errors[key]} onBusyChange={(b) => setUploading((n) => n + (b ? 1 : -1))} testId={`sk-${key}`} />
            ))}
          </div>
          {errors.documents && <p className="mt-2 text-[11px] font-medium text-rose-500" role="alert">
              {errors.documents}
            </p>}
        </div>
      </div>
    </Modal>
  );
}
