import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api.js';
import { useAuth } from '../../lib/auth.jsx';
import { useAction, useQuery } from '../../lib/hooks.js';
import { formatDate } from '../../lib/format.js';
import { checkUpload } from '../../lib/validation.js';
import { Alert, Badge, Button, Card, EmptyState, Icon, PageHeader, PageSkeleton, QueryState, Tabs } from '../../components/ui.jsx';
import { Field, Input, Toggle } from '../../components/Form.jsx';
import { ConfirmDialog, Modal } from '../../components/Modal.jsx';
import { useToast } from '../../components/Toast.jsx';

const AUDIENCES = [
  { value: 'member', label: 'Member home', icon: 'fa-solid fa-house-user' },
  { value: 'vendor', label: 'Vendor dashboard', icon: 'fa-solid fa-store' },
];
const IMAGE_MAX_MB = 5;
const VIDEO_MAX_MB = 30;
const VIDEO_TYPES = ['video/mp4', 'video/webm'];
/** Recommended upload size for a shape: 1200 px wide. */
const bestSize = (ratio) => `${1200} × ${Math.round(1200 / ratio)} px`;
const isVideo = (m) => m?.mediaType === 'video' || /^video\//.test(m?.mimeType || '');
const mediaSrc = (m) => m?.videoUrl || m?.imageUrl || m?.url || null;
/** Custom shape: whole numbers 1–100, width : height between 1:1 and 5:1 (same rule as the server). */
const customProblem = (w, h) => {
  const W = Number(w);
  const H = Number(h);
  if (!Number.isInteger(W) || !Number.isInteger(H) || W < 1 || H < 1 || W > 100 || H > 100) return 'Enter whole numbers from 1 to 100';
  if (W / H < 1 || W / H > 5) return 'Width ÷ height must be between 1 (square) and 5 (a thin strip)';
  return null;
};

/** A banner picture or video, filling its box. Videos play muted on a loop, like in the app. */
function BannerMedia({ item, alt = '', lazy = false }) {
  const src = mediaSrc(item);
  if (!src) return null;
  if (isVideo(item)) return <video src={src} className="h-full w-full object-cover" muted autoPlay loop playsInline preload="metadata" aria-label={alt || 'Banner video'} data-testid="banner-video" />;
  return <img src={src} alt={alt} className="h-full w-full object-cover" loading={lazy ? 'lazy' : undefined} />;
}

/**
 * How big the banner is in the app for this screen: shape (width : height) and full width (edge to edge, no rounded
 * corners). Preview = a phone-width frame with the first banner.
 */
function DisplayCard({ audience, display, shapes, sample, manage, onSaved }) {
  const toast = useToast();
  const [v, setV] = useState(display);
  useEffect(() => setV(display), [display]);
  const custom = v.shape === 'custom';
  const problem = custom ? customProblem(v.width, v.height) : null;
  const body = custom ? { shape: 'custom', width: Number(v.width), height: Number(v.height), fullWidth: v.fullWidth } : { shape: v.shape, fullWidth: v.fullWidth };
  const [save, saving] = useAction(() => api.put(`/platform/banners/display/${audience}`, body), { toast, success: 'Banner size saved — the app uses it the next time the screen opens', onDone: onSaved });
  const preset = shapes.find((x) => x.key === v.shape && !x.custom);
  const ratio = custom ? (problem ? display.aspectRatio || 2.5 : Number(v.width) / Number(v.height)) : preset?.aspectRatio || 2.5;
  const changed = v.shape !== display.shape || v.fullWidth !== display.fullWidth || (custom && (Number(v.width) !== display.width || Number(v.height) !== display.height));
  const pickShape = (x) => setV(x.custom ? { ...v, shape: 'custom', width: v.width || display.width || 4, height: v.height || display.height || 1 } : { ...v, shape: x.key });
  return (
    <Card title="Banner size in the app" className="mb-5">
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1fr_260px]" data-testid="banner-display">
        <div className="space-y-4">
          <div>
            <p className="mb-2 text-xs font-semibold text-gray-700">Shape (width : height)</p>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Banner shape">
              {shapes.map((x) => (
                <button
                  key={x.key}
                  type="button"
                  role="radio"
                  aria-checked={v.shape === x.key}
                  disabled={!manage}
                  onClick={() => pickShape(x)}
                  className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors disabled:cursor-not-allowed ${v.shape === x.key ? 'border-brand bg-brand/10 text-brand' : 'border-gray-200 text-gray-600 hover:border-gray-300'}`}
                  data-testid={`banner-shape-${x.key}`}
                >
                  {x.label}
                </button>
              ))}
            </div>
            {custom && (
              <div className="mt-3 flex flex-wrap items-end gap-2" data-testid="banner-custom">
                <Field label="Width" htmlFor="banner-w" className="w-24">
                  <Input id="banner-w" name="width" type="number" inputMode="numeric" min={1} max={100} step={1} value={v.width ?? ''} disabled={!manage} onChange={(e) => setV({ ...v, width: e.target.value })} data-testid="banner-custom-width" />
                </Field>
                <span className="pb-2.5 text-sm font-bold text-gray-500">:</span>
                <Field label="Height" htmlFor="banner-h" className="w-24">
                  <Input id="banner-h" name="height" type="number" inputMode="numeric" min={1} max={100} step={1} value={v.height ?? ''} disabled={!manage} onChange={(e) => setV({ ...v, height: e.target.value })} data-testid="banner-custom-height" />
                </Field>
              </div>
            )}
            {problem ? (
              <p className="mt-2 text-[11px] font-medium text-rose-500" role="alert">
                {problem}
              </p>
            ) : (
              <p className="mt-2 text-[11px] text-gray-500">Lower number = taller banner. Upload images or videos at about {bestSize(ratio)} so nothing important is cropped.</p>
            )}
          </div>
          <Toggle checked={v.fullWidth} disabled={!manage} onChange={(x) => setV({ ...v, fullWidth: x })} name="fullWidth" label="Full screen width" description="Edge to edge with square corners, instead of a rounded card with space on both sides." />
          {manage && (
            <div className="flex justify-end">
              <Button icon="fa-regular fa-floppy-disk" loading={saving} disabledReason={problem || (changed ? null : 'Nothing changed')} onClick={save} data-testid="banner-display-save">
                Save size
              </Button>
            </div>
          )}
        </div>
        <div className="mx-auto w-[240px] rounded-[22px] border-4 border-gray-800 bg-slate-100 py-3" aria-label="Preview">
          <div className={v.fullWidth ? '' : 'px-3'}>
            <div className={`w-full overflow-hidden bg-slate-700 ${v.fullWidth ? '' : 'rounded-lg'}`} style={{ aspectRatio: ratio }}>
              <BannerMedia item={sample} />
            </div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 px-3">
            <div className="h-10 rounded-md bg-white" />
            <div className="h-10 rounded-md bg-white" />
          </div>
          <p className="mt-2 text-center text-[10px] text-gray-400">Preview</p>
        </div>
      </div>
    </Card>
  );
}

/** Upload one banner image or video, then save it with an optional title (alt text — never drawn on the banner). */
function AddBannerModal({ audience, ratio = 2.5, onClose, onSaved }) {
  const toast = useToast();
  const fileRef = useRef(null);
  const [media, setMedia] = useState(null);
  const [title, setTitle] = useState('');
  const [active, setActive] = useState(true);
  const [error, setError] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const pick = async (file) => {
    if (!file) return;
    const video = VIDEO_TYPES.includes(file.type) || /\.(mp4|m4v|webm)$/i.test(file.name || '');
    const problem = video ? (file.size > VIDEO_MAX_MB * 1024 * 1024 ? `Video is too large (max ${VIDEO_MAX_MB} MB)` : null) : checkUpload(file, { allowPdf: false, maxBytes: IMAGE_MAX_MB * 1024 * 1024 });
    if (problem) return setError(problem);
    setError(null);
    setUploading(true);
    try {
      setMedia(await api.upload('/platform/banners/uploads', file));
    } catch (err) {
      setError(err?.message || 'Upload failed. Try again.');
    } finally {
      setUploading(false);
    }
  };
  const save = async () => {
    if (!media?._id) return setError('Choose an image or a video first');
    setSaving(true);
    try {
      await api.post('/platform/banners', { audience, imageId: media._id, title: title.trim() || undefined, active });
      toast.success('Banner added');
      onSaved();
    } catch (err) {
      setError(err?.message || 'Could not save the banner.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      busy={saving}
      icon="fa-regular fa-images"
      title={`Add a banner · ${AUDIENCES.find((a) => a.value === audience)?.label}`}
      subtitle={`A JPG, PNG or WebP image up to ${IMAGE_MAX_MB} MB, or an MP4 / WebM video up to ${VIDEO_MAX_MB} MB (plays muted in the app). Best size ${bestSize(ratio)} for the shape chosen for this screen — other sizes are cropped to fit.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button icon="fa-regular fa-floppy-disk" loading={saving} disabledReason={uploading ? 'Wait for the upload to finish' : !media ? 'Choose an image or a video first' : null} onClick={save} data-testid="banner-save">
            Add banner
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="banner-form">
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          style={{ aspectRatio: ratio }}
          className="relative flex w-full items-center justify-center overflow-hidden rounded-xl border-2 border-dashed border-gray-200 bg-gray-50 text-gray-400 transition-colors hover:border-brand hover:text-brand focus:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
          aria-label={media ? 'Replace the banner image or video' : 'Choose a banner image or video'}
        >
          <BannerMedia item={media} />
          <span className={media ? 'absolute bottom-2 right-2 rounded-full bg-white/90 px-3 py-1 text-[11px] font-semibold text-gray-700 shadow' : 'flex flex-col items-center gap-2 text-xs font-semibold'}>
            {uploading ? (
              'Uploading…'
            ) : media ? (
              isVideo(media) ? 'Replace video' : 'Replace image'
            ) : (
              <>
                <Icon name="fa-regular fa-images" className="text-2xl" /> Choose an image or a video
              </>
            )}
          </span>
        </button>
        <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm" className="hidden" onChange={(e) => (pick(e.target.files?.[0]), (e.target.value = ''))} data-testid="banner-file" />
        {error && (
          <p className="text-[11px] font-medium text-rose-500" role="alert">
            {error}
          </p>
        )}
        <Field label="Title (optional)" htmlFor="banner-title" hint="For screen readers and your own reference. It is not shown on the banner.">
          <Input id="banner-title" name="title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="e.g. Diwali offers" />
        </Field>
        <Toggle checked={active} onChange={setActive} name="active" label="Show in the app now" description="Turn off to save it without showing it yet." />
      </div>
    </Modal>
  );
}

/**
 * Master Admin → App banners (area `banners`): the images on the member home and vendor dashboard in the app
 * (skills/app-banners). The app shows active ones in this order as a swipeable carousel, without any text on top.
 */
export default function Banners() {
  const { canManage } = useAuth();
  const toast = useToast();
  const manage = canManage('banners');
  const [audience, setAudience] = useState('member');
  const q = useQuery(() => api.get('/platform/banners'), []);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const [update, updating] = useAction((id, body) => api.patch(`/platform/banners/${id}`, body), { toast, onDone: q.reload });
  // Reorder = swap the two banners' positions.
  const [swap, swapping] = useAction((a, b) => Promise.all([api.patch(`/platform/banners/${a._id}`, { sort: b.sort }), api.patch(`/platform/banners/${b._id}`, { sort: a.sort })]), { toast, onDone: q.reload });
  const [remove, removing] = useAction((id) => api.del(`/platform/banners/${id}`), { toast, success: 'Banner deleted', onDone: () => (setDeleting(null), q.reload()) });
  return (
    <div data-testid="banners-page">
      <PageHeader
        title="App banners"
        subtitle="Images and videos shown at the top of the member home screen and the vendor dashboard in the NIVASA app. Active banners rotate in this order — an image stays 5 seconds, a video plays muted to its end — and members and vendors can swipe them."
        actions={
          manage && (
            <Button icon="fa-solid fa-plus" disabledReason={q.data && q.data[audience].length >= q.data.limit ? `At most ${q.data.limit} banners per screen` : null} onClick={() => setAdding(true)} data-testid="banner-add">
              Add banner
            </Button>
          )
        }
      />
      <Tabs className="mb-4 flex-wrap" tabs={AUDIENCES.map((a) => ({ ...a, count: q.data ? q.data[a.value].filter((b) => b.active).length : undefined }))} value={audience} onChange={setAudience} />
      <QueryState query={q} skeleton={<PageSkeleton rows={3} />}>
        {(d) => {
          const items = d[audience];
          const ratio = d.display?.[audience]?.aspectRatio || 2.5;
          const displayCard = d.display ? <DisplayCard audience={audience} display={d.display[audience]} shapes={d.shapes} sample={items.find((b) => b.active) || items[0]} manage={manage} onSaved={q.reload} /> : null;
          if (!items.length)
            return (
              <>
              {displayCard}
              <Card>
                <EmptyState icon="fa-regular fa-images" title="No banners yet" message={`The app shows the plain building photo on the ${audience === 'member' ? 'member home' : 'vendor dashboard'} until you add one.`} action={manage && <Button icon="fa-solid fa-plus" onClick={() => setAdding(true)}>Add banner</Button>} />
              </Card>
              </>
            );
          return (
            <>
            {displayCard}
            <div className="grid grid-cols-1 gap-5 md:grid-cols-2 2xl:grid-cols-3" data-testid="banner-list">
              {items.map((b, i) => (
                <Card key={b._id} padded={false} className={b.active ? '' : 'opacity-70'}>
                  <div className="relative w-full overflow-hidden rounded-t-xl bg-gray-100" style={{ aspectRatio: ratio }}>
                    <BannerMedia item={b} alt={b.title || 'Banner'} lazy />
                    <span className="absolute left-2 top-2 rounded-full bg-white/90 px-2 py-0.5 text-[10px] font-bold text-gray-700 shadow">#{i + 1}</span>
                    {isVideo(b) && (
                      <span className="absolute right-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-bold text-white shadow">
                        <Icon name="fa-solid fa-play" className="mr-1" />
                        Video
                      </span>
                    )}
                  </div>
                  <div className="space-y-3 p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-gray-800">{b.title || <span className="text-gray-400">No title</span>}</p>
                        <p className="text-[11px] text-gray-400">Added {formatDate(b.createdAt)}</p>
                      </div>
                      <Badge tone={b.active ? 'success' : 'neutral'}>{b.active ? 'Showing' : 'Hidden'}</Badge>
                    </div>
                    {manage && (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button size="xs" variant="ghost" icon="fa-solid fa-arrow-up" disabledReason={i === 0 ? 'Already first' : null} loading={swapping} onClick={() => swap(b, items[i - 1])} aria-label="Move earlier">
                          Earlier
                        </Button>
                        <Button size="xs" variant="ghost" icon="fa-solid fa-arrow-down" disabledReason={i === items.length - 1 ? 'Already last' : null} loading={swapping} onClick={() => swap(b, items[i + 1])} aria-label="Move later">
                          Later
                        </Button>
                        <Button size="xs" variant="outline" icon={b.active ? 'fa-regular fa-eye-slash' : 'fa-regular fa-eye'} loading={updating} onClick={() => update(b._id, { active: !b.active })} data-testid="banner-toggle">
                          {b.active ? 'Hide' : 'Show'}
                        </Button>
                        <Button size="xs" variant="danger-outline" icon="fa-regular fa-trash-can" className="ml-auto" onClick={() => setDeleting(b)} data-testid="banner-delete">
                          Delete
                        </Button>
                      </div>
                    )}
                  </div>
                </Card>
              ))}
            </div>
            </>
          );
        }}
      </QueryState>
      {!manage && (
        <Alert tone="info" className="mt-5">
          You can see the banners. Adding, ordering or deleting them needs the “App banners · manage” permission.
        </Alert>
      )}
      {adding && <AddBannerModal audience={audience} ratio={q.data?.display?.[audience]?.aspectRatio} onClose={() => setAdding(false)} onSaved={() => (setAdding(false), q.reload())} />}
      <ConfirmDialog open={Boolean(deleting)} onClose={() => setDeleting(null)} onConfirm={() => remove(deleting._id)} busy={removing} title="Delete banner" confirmLabel="Delete" message="It disappears from the app straight away. This can’t be undone — you can upload it again later." />
    </div>
  );
}
