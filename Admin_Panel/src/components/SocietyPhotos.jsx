import { mediaHref } from '../lib/api.js';

/** Society photos (1–4, from "Add society"): thumbnails that open the full image in a new tab. */
export function SocietyPhotos({ photos, testId = 'society-photos', empty = 'No photos uploaded' }) {
  if (!photos?.length) return <p className="mt-0.5 text-xs text-gray-400">{empty}</p>;
  return (
    <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid={testId}>
      {photos.map((p, i) => (
        <a key={p._id} href={mediaHref(p.url)} target="_blank" rel="noopener noreferrer" className="block aspect-[4/3] overflow-hidden rounded-lg border border-gray-100 bg-gray-50 hover:border-brand/40" aria-label={`Open society photo ${i + 1}`}>
          <img src={mediaHref(p.url)} alt={`Society photo ${i + 1}`} className="h-full w-full object-cover" loading="lazy" />
        </a>
      ))}
    </div>
  );
}
