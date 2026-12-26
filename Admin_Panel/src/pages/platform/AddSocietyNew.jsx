import { useId, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../../lib/api.js';
import { useAuth } from '../../lib/auth.jsx';
import { INDIAN_STATES } from '../../lib/india.js';
import { focusFirstError } from '../../lib/validation.js';
import { emptySociety, SOCIETY_PHOTOS_MAX, societyPayload, societyServerErrors } from '../../lib/addSociety.js';
import { PROPERTY_TYPES, REGISTRATION_STATUSES, unitsLabel } from '../../lib/propertyDetails.js';
import { Alert, Button, Card, cx, Icon, PageHeader } from '../../components/ui.jsx';
import { Field, FileUploader, Input, Select } from '../../components/Form.jsx';
import { LocationFields } from '../../components/LocationFields.jsx';
import { UploadTile } from '../../components/UploadTile.jsx';
import { useToast } from '../../components/Toast.jsx';

const UPLOADS = '/platform/society-registrations/uploads';

function Section({ step, title, subtitle, children }) {
  return (
    <Card
      className="mb-6"
      title={
        <span className="flex items-center gap-2">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-light text-[10px] font-bold text-brand">{step}</span>
          {title}
        </span>
      }
    >
      {subtitle && <p className="-mt-1 mb-4 text-[11px] leading-relaxed text-brand-muted">{subtitle}</p>}
      {children}
    </Card>
  );
}

/** Radio cards; inputs carry `name` so focusFirstError lands on them. */
function Choice({ label, name, options, value, onChange, error, testId }) {
  return (
    <Field label={label} required error={error}>
      <div role="radiogroup" aria-label={label} className="grid grid-cols-2 gap-2">
        {options.map((o) => {
          const on = value === o.value;
          return (
            <label key={o.value} className={cx('flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors focus-within:ring-2 focus-within:ring-brand/30', on ? 'border-brand bg-brand-light/60' : error ? 'border-rose-300 bg-white' : 'border-gray-200 bg-white hover:border-brand/50')}>
              <input type="radio" name={name} value={o.value} checked={on} onChange={() => onChange(o.value)} className="mt-0.5 h-3.5 w-3.5 accent-[#2563eb]" data-testid={`${testId}-${o.value}`} />
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-gray-700">
                  {o.icon && <Icon name={o.icon} className="text-[11px] text-brand" />}
                  {o.label}
                </span>
                {o.hint && <span className="mt-0.5 block text-[11px] leading-snug text-brand-muted">{o.hint}</span>}
              </span>
            </label>
          );
        })}
      </div>
    </Field>
  );
}

/**
 * Master Admin → Add society → form (onboarding.manage). POST /platform/society-registrations: the application is
 * submitted for approval, never created directly (docs/backend/API.md "Add society").
 */
export default function AddSocietyNew() {
  const navigate = useNavigate();
  const toast = useToast();
  const { isOwner } = useAuth();
  const uid = useId();
  const id = (k) => `${uid}-${k}`;
  const [v, setV] = useState(emptySociety);
  const [errors, setErrors] = useState({});
  const [general, setGeneral] = useState(null);
  const [uploading, setUploading] = useState(0);
  const [busy, setBusy] = useState(false);

  const clear = (keys) => setErrors((e) => (keys.some((k) => e[k]) ? Object.fromEntries(Object.entries(e).filter(([k]) => !keys.includes(k))) : e));
  const set = (patch) => (setV((x) => ({ ...x, ...patch })), clear(Object.keys(patch)));
  const bind = (k) => ({ id: id(k), name: k, value: v[k], onChange: (e) => set({ [k]: e.target.value }), invalid: Boolean(errors[k]) });
  const onBusyChange = (b) => setUploading((n) => Math.max(0, n + (b ? 1 : -1)));
  const building = v.propertyType !== 'plot';
  const same = v.sameAsPromoter;

  const submit = async (e) => {
    e.preventDefault();
    if (busy || uploading) return;
    setGeneral(null);
    const { errors: errs, body } = societyPayload(v);
    setErrors(errs);
    if (!body) {
      setTimeout(() => focusFirstError(errs), 0);
      return;
    }
    setBusy(true);
    try {
      const r = await api.post('/platform/society-registrations', body);
      toast.success(`Sent for approval — reference ${r.referenceCode}`, 8000);
      navigate('/admin/add-society');
    } catch (err) {
      const { fields, general: msg } = societyServerErrors(err, { sameAsPromoter: same });
      setErrors(fields);
      setGeneral(msg);
      if (Object.keys(fields).length) setTimeout(() => focusFirstError(fields), 0);
      else window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setBusy(false);
    }
  };

  const errorCount = Object.keys(errors).length;
  return (
    <form onSubmit={submit} noValidate data-testid="add-society-form" className="mx-auto max-w-4xl">
      <PageHeader
        back={
          <Link to="/admin/add-society" className="mb-1 inline-flex items-center gap-1.5 text-[11px] font-semibold text-gray-500 hover:text-brand">
            <Icon name="fa-solid fa-arrow-left" /> Add society
          </Link>
        }
        title="Add a society"
        subtitle="Fill this in with the society’s committee. It is sent for approval with your name on it; the society goes live only after it is approved."
      />
      {general && (
        <Alert tone="danger" className="mb-5" title="The society was not sent">
          {general}
        </Alert>
      )}
      {!isOwner && (
        <Alert tone="info" className="mb-5">
          You can’t approve a society you added — the owner or another Partner does that. Its status shows under <b>Add society</b>.
        </Alert>
      )}

      <Section step="1" title="Society" subtitle="Shown to members and used for official contact.">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Society name" required htmlFor={id('societyName')} error={errors.societyName} className="sm:col-span-2">
            <Input {...bind('societyName')} maxLength={160} autoComplete="off" placeholder="e.g. Green Meadows Co-operative Housing Society" data-testid="add-society-name" />
          </Field>
          <Field label="Society contact number" required htmlFor={id('phone')} error={errors.phone} hint="Mobile, or landline with STD code (e.g. 033 2234 5678)">
            <Input {...bind('phone')} prefix="+91" inputMode="tel" maxLength={14} autoComplete="off" placeholder="98765 43210" data-testid="add-society-phone" />
          </Field>
          <Field label="Society email" required htmlFor={id('email')} error={errors.email}>
            <Input {...bind('email')} type="email" maxLength={200} autoComplete="off" placeholder="office@society.org" data-testid="add-society-email" />
          </Field>
        </div>
      </Section>

      <Section step="2" title="Property" subtitle="For a plot layout there are no buildings or floors — only the number of plots.">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Choice label="Type of property" name="propertyType" options={PROPERTY_TYPES} value={v.propertyType} onChange={(x) => set({ propertyType: x })} error={errors.propertyType} testId="add-society-type" />
          <Choice label="Society registration status" name="registrationStatus" options={REGISTRATION_STATUSES} value={v.registrationStatus} onChange={(x) => set({ registrationStatus: x })} error={errors.registrationStatus} testId="add-society-registration" />
        </div>
        <div className={cx('mt-4 grid grid-cols-1 gap-4', building ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}>
          <Field label={unitsLabel(v.propertyType)} required htmlFor={id('totalUnits')} error={errors.totalUnits}>
            <Input {...bind('totalUnits')} inputMode="numeric" maxLength={6} placeholder="e.g. 120" data-testid="add-society-units" />
          </Field>
          {building && (
            <Field label="Total number of buildings" required htmlFor={id('totalBuildings')} error={errors.totalBuildings}>
              <Input {...bind('totalBuildings')} inputMode="numeric" maxLength={4} placeholder="e.g. 4" data-testid="add-society-buildings" />
            </Field>
          )}
          {building && (
            <Field label="Total number of floors" required htmlFor={id('totalFloors')} error={errors.totalFloors} hint="In the tallest building">
              <Input {...bind('totalFloors')} inputMode="numeric" maxLength={3} placeholder="e.g. 12" data-testid="add-society-floors" />
            </Field>
          )}
        </div>
        <div className="mt-5 grid grid-cols-1 gap-4 border-t border-gray-100 pt-5 sm:grid-cols-2">
          <Field label="Chief promoter name" required htmlFor={id('promoterName')} error={errors.promoterName}>
            <Input {...bind('promoterName')} maxLength={120} autoComplete="off" placeholder="e.g. Kiran Joshi" data-testid="add-society-promoter-name" />
          </Field>
          <Field label="Chief promoter mobile number" required htmlFor={id('promoterPhone')} error={errors.promoterPhone} hint="10 digits, starts with 6, 7, 8 or 9">
            <Input {...bind('promoterPhone')} prefix="+91" inputMode="tel" maxLength={14} autoComplete="off" placeholder="98765 43210" data-testid="add-society-promoter-phone" />
          </Field>
          <Field label="Builder / developer name" htmlFor={id('builderName')} error={errors.builderName} hint="If any">
            <Input {...bind('builderName')} maxLength={160} autoComplete="off" placeholder="e.g. Sunrise Developers" data-testid="add-society-builder-name" />
          </Field>
          <Field label="Builder / developer mobile number" htmlFor={id('builderPhone')} error={errors.builderPhone} hint="If any">
            <Input {...bind('builderPhone')} prefix="+91" inputMode="tel" maxLength={14} autoComplete="off" placeholder="98765 43210" data-testid="add-society-builder-phone" />
          </Field>
        </div>
      </Section>

      <Section step="3" title="Address & location" subtitle="The map location is required so members and service providers can find the society.">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Street address" required htmlFor={id('addressLine')} error={errors.addressLine} className="sm:col-span-2">
            <Input {...bind('addressLine')} maxLength={300} autoComplete="off" placeholder="Building / street / landmark" data-testid="add-society-address" />
          </Field>
          <Field label="Area / locality" htmlFor={id('area')} error={errors.area}>
            <Input {...bind('area')} maxLength={120} placeholder="e.g. Salt Lake" data-testid="add-society-area" />
          </Field>
          <Field label="City" required htmlFor={id('city')} error={errors.city}>
            <Input {...bind('city')} maxLength={80} placeholder="e.g. Kolkata" data-testid="add-society-city" />
          </Field>
          <Field label="State" required htmlFor={id('state')} error={errors.state}>
            <Select {...bind('state')} data-testid="add-society-state">
              <option value="">Select state</option>
              {INDIAN_STATES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="PIN code" required htmlFor={id('pincode')} error={errors.pincode}>
            <Input {...bind('pincode')} inputMode="numeric" maxLength={6} placeholder="6 digits" data-testid="add-society-pincode" />
          </Field>
        </div>
        <div className="mt-5 border-t border-gray-100 pt-5">
          <p className="form-label">
            Society location<span className="ml-0.5 text-brand-danger">*</span>
          </p>
          <LocationFields value={{ lat: v.lat, lng: v.lng, label: v.label }} onChange={set} errors={errors} searchHint="Type at least 3 characters, then pick a result. Only use your location if you are at the society gate." emptyHint="Required. Search the address, use your location at the gate, or type the coordinates." />
        </div>
      </Section>

      <Section step="4" title="First admin" subtitle="This person becomes the society’s first admin after approval and gets an email link to set a password.">
        <label className="mb-4 inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-gray-700">
          <input type="checkbox" name="sameAsPromoter" checked={same} onChange={(e) => set({ sameAsPromoter: e.target.checked })} className="h-3.5 w-3.5 rounded border-gray-300 accent-[#2563eb]" data-testid="add-society-same-as-promoter" />
          Same as chief promoter
        </label>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field label="Full name" required htmlFor={id('repName')} error={same ? undefined : errors.repName} hint={same ? 'Chief promoter’s name' : undefined}>
            <Input {...bind('repName')} value={same ? v.promoterName : v.repName} disabled={same} maxLength={120} autoComplete="off" data-testid="add-society-rep-name" />
          </Field>
          <Field label="Designation" htmlFor={id('repDesignation')} error={errors.repDesignation} hint="Optional — e.g. Secretary">
            <Input {...bind('repDesignation')} maxLength={80} autoComplete="off" data-testid="add-society-rep-designation" />
          </Field>
          <Field label="Mobile number" required htmlFor={id('repPhone')} error={same ? undefined : errors.repPhone} hint={same ? 'Chief promoter’s mobile' : '10 digits, starts with 6, 7, 8 or 9'}>
            <Input {...bind('repPhone')} value={same ? v.promoterPhone : v.repPhone} disabled={same} prefix="+91" inputMode="tel" maxLength={14} autoComplete="off" data-testid="add-society-rep-phone" />
          </Field>
          <Field label="Email" required htmlFor={id('repEmail')} error={errors.repEmail} hint="Used to sign in to the society portal">
            <Input {...bind('repEmail')} type="email" maxLength={200} autoComplete="off" placeholder="name@example.com" data-testid="add-society-rep-email" />
          </Field>
        </div>
      </Section>

      <Section step="5" title="Society photos" subtitle={`At least 1, up to ${SOCIETY_PHOTOS_MAX}: the building / gate / campus. JPG, PNG or WEBP, up to 8 MB each.`}>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4" data-testid="add-society-photos">
          {[...(v.photos || []), ...((v.photos || []).length < SOCIETY_PHOTOS_MAX ? [null] : [])].map((ph, i) => (
            <UploadTile
              key={ph?._id || 'new'}
              label={ph ? `Photo ${i + 1}` : (v.photos || []).length ? 'Add another photo' : 'Society photo *'}
              name={`photo${i}`}
              endpoint={UPLOADS}
              allowPdf={false}
              value={ph}
              onChange={(x) => {
                // Uploads finish asynchronously: change the latest list, found by id (not by a stale index).
                setV((cur) => {
                  const list = [...(cur.photos || [])];
                  const at = ph ? list.findIndex((p) => p._id === ph._id) : -1;
                  if (at < 0 && x) list.push(x);
                  else if (at >= 0 && x) list[at] = x;
                  else if (at >= 0) list.splice(at, 1);
                  return { ...cur, photos: list.slice(0, SOCIETY_PHOTOS_MAX) };
                });
                clear(['photos']);
              }}
              onBusyChange={onBusyChange}
              testId={ph ? `add-society-photo-${i}` : 'add-society-photo-new'}
            />
          ))}
        </div>
        {errors.photos && (
          <p className="mt-2 text-[11px] font-medium text-rose-500" role="alert" data-testid="add-society-photos-error">
            {errors.photos}
          </p>
        )}
      </Section>

      <Section step="6" title="Documents" subtitle="JPG, PNG, WEBP or PDF, up to 8 MB each. Files are visible only to the platform team.">
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-[220px_1fr]">
          <UploadTile label="Sanctioned layout plan *" name="layoutPlan" endpoint={UPLOADS} value={v.layoutPlan} onChange={(x) => set({ layoutPlan: x })} error={errors.layoutPlan} onBusyChange={onBusyChange} testId="add-society-layout-plan" />
          <div className="min-w-0">
            <p className="form-label">Other documents</p>
            <p className="mb-2 text-[11px] leading-relaxed text-brand-muted">Optional: registration certificate, committee letter authorising the first admin, or similar proof.</p>
            <FileUploader files={v.documents} onChange={(x) => set({ documents: x })} max={6} name="documents" label="Upload documents" testId="add-society-documents-input" onUpload={async (file) => {
                onBusyChange(true);
                try {
                  return await api.upload(UPLOADS, file);
                } finally {
                  onBusyChange(false);
                }
              }} />
            {errors.documents && <p className="mt-1.5 text-[11px] font-medium text-rose-500" role="alert">{errors.documents}</p>}
          </div>
        </div>
      </Section>

      <div className="sticky bottom-0 z-10 -mx-4 flex flex-col-reverse gap-2 border-t border-gray-100 bg-white/95 px-4 py-3 backdrop-blur sm:mx-0 sm:flex-row sm:items-center sm:justify-end sm:rounded-xl sm:border">
        {errorCount > 0 && (
          <p className="mr-auto text-[11px] font-medium text-rose-500" role="status">
            {errorCount === 1 ? '1 field needs attention' : `${errorCount} fields need attention`}
          </p>
        )}
        <Button variant="ghost" onClick={() => navigate('/admin/add-society')} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" icon="fa-solid fa-paper-plane" loading={busy} disabledReason={uploading ? 'Wait for the upload to finish' : null} data-testid="add-society-submit">
          Send for approval
        </Button>
      </div>
    </form>
  );
}
